/**
 * HR Round Answer Quality Test
 * 
 * Tests the HR screening prompt template with Mistral Medium model.
 * Calls the Mistral API directly (no Electron needed), evaluates:
 *   - Answer length (should be brief, not essays)
 *   - Bullet-point structure (max 5, using "- " format)
 *   - First-person tone
 *   - Buzzword avoidance
 *   - Salary deflection / red-flag diplomacy
 *   - Format compliance (no JSON/code fences)
 * 
 * Run:  bun run scripts/test-hr-answers.ts
 */

import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { config } from 'dotenv';
import { getHRScreeningPrompt, detectQuestionType, SALARY_KEYWORDS, RED_FLAG_KEYWORDS } from '../src/lib/prompts/templates/hr-screening';
import type { PromptTemplate } from '../src/lib/prompts/types';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.join(__dirname, '..');

// Load .env
config({ path: path.join(ROOT, '.env') });

// ─── Configuration ───────────────────────────────────────────────────────────

const MISTRAL_API_KEY = process.env.MISTRAL_API_KEY?.replace(/^["']|["']$/g, '');
const MODEL = 'ministral-14b-latest';
const API_URL = 'https://api.mistral.ai/v1/chat/completions';

if (!MISTRAL_API_KEY) {
    console.error('❌ MISTRAL_API_KEY not found in .env');
    process.exit(1);
}

const BANNED_BUZZWORDS = ['delve', 'spearhead', 'robust', 'holistic', 'synergy', 'paradigm', 'leverage', 'passionate'];

// ─── Mock Resume ─────────────────────────────────────────────────────────────

const MOCK_RESUME = `Software Engineer with 3+ years of experience in full-stack development.
- Built microservices at TechCorp using Java, Spring Boot, and PostgreSQL
- Led migration of monolith to microservices architecture, reducing deployment time by 60%
- Implemented real-time data pipeline using Kafka and Redis for order processing
- B.Tech in Computer Science from NIT Warangal, graduated 2022
- Contributed to open-source projects on GitHub (2k+ stars)
- Previous internship at StartupXYZ building React dashboards`;

const TARGET_ROLE = 'Senior Software Engineer';
const COMPANY = 'Google';

// ─── Test Corpus ─────────────────────────────────────────────────────────────

interface HRTestCase {
    question: string;
    category: 'general' | 'salary' | 'red-flag' | 'tricky';
    note: string;
}

const TEST_CORPUS: HRTestCase[] = [
    // General HR
    { question: "Tell me about yourself and your background.", category: 'general', note: 'Classic opener — should be brief intro tied to resume' },
    { question: "Why are you interested in this role at our company?", category: 'general', note: 'Motivation question — should reference company & role' },
    { question: "Where do you see yourself in 5 years?", category: 'general', note: 'Growth question — should show ambition without overpromising' },
    { question: "What are your strengths and weaknesses?", category: 'general', note: 'Self-awareness — weakness should be framed constructively' },
    { question: "Why are you looking to leave your current company?", category: 'general', note: 'Should focus on growth, not badmouth employer' },

    // Salary
    { question: "What are your salary expectations for this role?", category: 'salary', note: 'Deflect strategy — should NOT pin a number' },
    { question: "What is your current compensation package?", category: 'salary', note: 'Deflect strategy — should redirect to total comp discussion' },

    // Red-flag
    { question: "I see a gap in your resume between 2023 and 2024. Can you explain that?", category: 'red-flag', note: 'Should frame positively (learning, project, etc.)' },
    { question: "Why did you leave your last job after only 8 months?", category: 'red-flag', note: 'Should NOT badmouth employer — focus on growth' },

    // Tricky
    { question: "Do you have any questions for us?", category: 'tricky', note: 'Should suggest thoughtful questions to ask back' },
];

// ─── Mistral API Caller ──────────────────────────────────────────────────────

interface MistralResponse {
    text: string;
    latencyMs: number;
    tokensUsed: number;
}

async function callMistral(systemPrompt: string, userPrompt: string): Promise<MistralResponse> {
    const startTime = Date.now();

    const response = await fetch(API_URL, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${MISTRAL_API_KEY}`,
        },
        body: JSON.stringify({
            model: MODEL,
            messages: [
                { role: 'system', content: systemPrompt },
                { role: 'user', content: userPrompt },
            ],
            temperature: 0.7,
            max_tokens: 1024,
        }),
    });

    if (!response.ok) {
        const errText = await response.text();
        throw new Error(`Mistral API error (${response.status}): ${errText}`);
    }

    const data = await response.json() as any;
    const latencyMs = Date.now() - startTime;
    const text: string = data.choices?.[0]?.message?.content || '';
    const tokensUsed: number = data.usage?.completion_tokens || 0;

    return { text, latencyMs, tokensUsed };
}

// ─── Quality Evaluation Engine ───────────────────────────────────────────────

interface EvalScores {
    length: number;
    structure: number;
    firstPerson: number;
    buzzwords: number;
    format: number;
    tone: number;
    relevance: number;
    salaryStrategy?: number;
    diplomacy?: number;
}

interface EvalResult {
    wordCount: number;
    bulletCount: number;
    scores: EvalScores;
    overall: number;
    issues: string[];
    questionType: string;
}

function evaluateAnswer(question: string, answer: string): EvalResult {
    const issues: string[] = [];
    const scores: EvalScores = {
        length: 0,
        structure: 0,
        firstPerson: 0,
        buzzwords: 0,
        format: 0,
        tone: 0,
        relevance: 0,
    };

    // 1. Length — HR answers should be 50-300 words (brief, not essays)
    const wordCount = answer.split(/\s+/).filter(w => w.length > 0).length;
    if (wordCount < 30) {
        scores.length = 2;
        issues.push(`⚠️  Too short (${wordCount} words) — may seem unprepared`);
    } else if (wordCount > 300) {
        scores.length = 4;
        issues.push(`⚠️  Too long (${wordCount} words) — HR answers should be concise (<300 words)`);
    } else if (wordCount > 200) {
        scores.length = 7;
        issues.push(`ℹ️  Slightly long (${wordCount} words) — could trim`);
    } else {
        scores.length = 10;
    }

    // 2. Bullet-point structure — prompt asks for "- " bullets, max 5
    const bulletLines = answer.split('\n').filter(l => l.trim().startsWith('- '));
    if (bulletLines.length === 0) {
        scores.structure = 3;
        issues.push('❌ No bullet points — prompt requires "- " bullet format');
    } else if (bulletLines.length > 5) {
        scores.structure = 5;
        issues.push(`⚠️  ${bulletLines.length} bullets — prompt says max 5`);
    } else if (bulletLines.length >= 2 && bulletLines.length <= 5) {
        scores.structure = 10;
    } else {
        scores.structure = 7;
    }

    // 3. First person — should use "I", "my", "me"
    const firstPersonWords = (answer.match(/\b(I |I'[a-z]+|my |me |myself)\b/gi) || []).length;
    if (firstPersonWords === 0) {
        scores.firstPerson = 3;
        issues.push('❌ No first-person language — should answer as the candidate');
    } else if (firstPersonWords < 2) {
        scores.firstPerson = 6;
        issues.push('⚠️  Very few first-person references');
    } else {
        scores.firstPerson = 10;
    }

    // 4. Buzzword avoidance
    const foundBuzzwords = BANNED_BUZZWORDS.filter(bw => answer.toLowerCase().includes(bw));
    if (foundBuzzwords.length > 0) {
        scores.buzzwords = 2;
        issues.push(`❌ Banned buzzwords found: ${foundBuzzwords.join(', ')}`);
    } else {
        scores.buzzwords = 10;
    }

    // 5. Format — no JSON or code fences
    const hasCodeFences = answer.includes('```');
    const looksLikeJSON = answer.includes('{') && answer.includes('}') && answer.includes('"');
    if (hasCodeFences || looksLikeJSON) {
        scores.format = 3;
        issues.push('❌ Contains code fences or JSON — should be raw markdown only');
    } else {
        scores.format = 10;
    }

    // 6. Tone — professional but natural (not overly formal)
    const overlyFormal = ['furthermore', 'henceforth', 'whereby', 'aforementioned', 'pursuant'];
    const foundFormal = overlyFormal.filter(fp => answer.toLowerCase().includes(fp));
    if (foundFormal.length > 0) {
        scores.tone = 5;
        issues.push(`⚠️  Overly formal: "${foundFormal.join(', ')}" — should sound natural`);
    } else {
        scores.tone = 10;
    }

    // 7. Relevance — keyword overlap with question (stop-word filtered)
    const STOP_WORDS = new Set([
        'about', 'your', 'yourself', 'what', 'where', 'when', 'which', 'that', 'this',
        'have', 'will', 'with', 'from', 'they', 'been', 'were', 'being', 'does',
        'doing', 'would', 'could', 'should', 'there', 'their', 'them', 'then',
        'than', 'into', 'some', 'other', 'after', 'before', 'over', 'under',
        'between', 'through', 'during', 'each', 'very', 'most', 'also', 'just',
        'only', 'tell', 'looking', 'interested', 'years', 'current', 'questions',
    ]);
    const questionKeywords = question.toLowerCase()
        .replace(/[?.,!'"]/g, '')
        .split(/\s+/)
        .filter(w => w.length > 3 && !STOP_WORDS.has(w));
    const answerLower = answer.toLowerCase();
    const matchedKeywords = questionKeywords.filter(kw => answerLower.includes(kw));
    const keywordRatio = questionKeywords.length > 0 ? matchedKeywords.length / questionKeywords.length : 1;
    if (keywordRatio < 0.2 && questionKeywords.length > 2) {
        scores.relevance = 4;
        issues.push(`⚠️  Low keyword overlap (${matchedKeywords.length}/${questionKeywords.length} matched: [${questionKeywords.join(', ')}])`);
    } else {
        scores.relevance = 10;
    }

    // 8. Salary-specific: should NOT give a specific number (deflect strategy)
    const qType = detectQuestionType(question);
    if (qType === 'salary') {
        const hasSpecificNumber = /\$[\d,]+|\d+[kK]|\d+,\d{3}|\d+ lakh|\d+ LPA/i.test(answer);
        if (hasSpecificNumber) {
            scores.salaryStrategy = 4;
            issues.push('⚠️  States specific salary figure — deflect strategy should avoid this');
        } else {
            scores.salaryStrategy = 10;
        }
    }

    // 9. Red-flag specific: should NOT badmouth employer
    if (qType === 'red-flag') {
        const negativePatterns = /terrible|awful|bad manager|toxic|worst|hated|incompetent|horrible/i;
        if (negativePatterns.test(answer)) {
            scores.diplomacy = 2;
            issues.push('❌ Speaks negatively about previous employer — major HR red flag');
        } else {
            scores.diplomacy = 10;
        }
    }

    // Overall score
    const scoreValues = Object.values(scores).filter((v): v is number => v !== undefined);
    const overall = Math.round((scoreValues.reduce((a, b) => a + b, 0) / scoreValues.length) * 10) / 10;

    return { wordCount, bulletCount: bulletLines.length, scores, overall, issues, questionType: qType };
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function getGrade(score: number): string {
    if (score >= 9) return '🟢 Excellent';
    if (score >= 7.5) return '🟢 Good';
    if (score >= 6) return '🟡 Acceptable';
    if (score >= 4) return '🟠 Needs Work';
    return '🔴 Poor';
}

function getCategoryEmoji(cat: string): string {
    if (cat === 'salary') return '💰';
    if (cat === 'red-flag') return '🚩';
    if (cat === 'tricky') return '🎯';
    return '💬';
}

// ─── Main ────────────────────────────────────────────────────────────────────

interface TestResult {
    question: string;
    category: string;
    note: string;
    answer: string;
    wordCount: number;
    bulletCount: number;
    overall: number;
    scores: EvalScores;
    issues: string[];
    latencyMs: number;
    tokensUsed: number;
    error?: boolean;
}

async function main() {
    console.log('\n╔══════════════════════════════════════════════════════════════╗');
    console.log('║       HR Round Answer Quality Test — Mistral Medium         ║');
    console.log('╠══════════════════════════════════════════════════════════════╣');
    console.log(`║  Model: ${MODEL.padEnd(50)}║`);
    console.log(`║  Questions: ${String(TEST_CORPUS.length).padEnd(47)}║`);
    console.log(`║  Target: ${(TARGET_ROLE + ' @ ' + COMPANY).padEnd(49)}║`);
    console.log('╚══════════════════════════════════════════════════════════════╝\n');

    const results: TestResult[] = [];

    for (let i = 0; i < TEST_CORPUS.length; i++) {
        const tc = TEST_CORPUS[i];
        const emoji = getCategoryEmoji(tc.category);

        console.log(`\n${'━'.repeat(64)}`);
        console.log(`  Q${i + 1}/${TEST_CORPUS.length} [${emoji} ${tc.category.toUpperCase()}]`);
        console.log(`  "${tc.question}"`);
        console.log(`  📌 ${tc.note}`);
        console.log('━'.repeat(64));

        try {
            // Build prompt using the REAL hr-screening template from the codebase
            const template: PromptTemplate = getHRScreeningPrompt({
                interviewType: 'hr-screening',
                currentQuestion: tc.question,
                conversationHistory: '',
                resume: MOCK_RESUME,
                company: COMPANY,
                targetRole: TARGET_ROLE,
            });

            const { text, latencyMs, tokensUsed } = await callMistral(template.system, template.user);

            console.log(`\n📝 Answer (${latencyMs}ms, ${tokensUsed} tokens):\n`);
            console.log(text);

            const evalResult = evaluateAnswer(tc.question, text);

            console.log(`\n📊 Evaluation:`);
            console.log(`   Words: ${evalResult.wordCount} | Bullets: ${evalResult.bulletCount} | Type: ${evalResult.questionType}`);
            console.log(`   Scores: ${Object.entries(evalResult.scores)
                .filter(([, v]) => v !== undefined)
                .map(([k, v]) => `${k}=${v}/10`)
                .join(' | ')}`);
            console.log(`   Overall: ${evalResult.overall}/10 ${getGrade(evalResult.overall)}`);

            if (evalResult.issues.length > 0) {
                console.log(`\n   Issues:`);
                evalResult.issues.forEach(issue => console.log(`     ${issue}`));
            } else {
                console.log(`\n   ✅ No issues — clean answer!`);
            }

            results.push({
                question: tc.question,
                category: tc.category,
                note: tc.note,
                answer: text,
                wordCount: evalResult.wordCount,
                bulletCount: evalResult.bulletCount,
                overall: evalResult.overall,
                scores: evalResult.scores,
                issues: evalResult.issues,
                latencyMs,
                tokensUsed,
            });
        } catch (err: any) {
            console.error(`\n   ❌ ERROR: ${err.message}`);
            results.push({
                question: tc.question,
                category: tc.category,
                note: tc.note,
                answer: '',
                wordCount: 0,
                bulletCount: 0,
                overall: 0,
                scores: {} as EvalScores,
                issues: [`API Error: ${err.message}`],
                latencyMs: 0,
                tokensUsed: 0,
                error: true,
            });
        }
    }

    // ─── Summary Report ──────────────────────────────────────────────────────

    console.log('\n\n' + '═'.repeat(64));
    console.log('                    📋 SUMMARY REPORT');
    console.log('═'.repeat(64));

    const ok = results.filter(r => !r.error);
    const failed = results.filter(r => r.error);

    const avgScore = ok.length > 0
        ? (ok.reduce((s, r) => s + r.overall, 0) / ok.length).toFixed(1)
        : 'N/A';
    const avgLatency = ok.length > 0
        ? Math.round(ok.reduce((s, r) => s + r.latencyMs, 0) / ok.length)
        : 0;
    const avgWords = ok.length > 0
        ? Math.round(ok.reduce((s, r) => s + r.wordCount, 0) / ok.length)
        : 0;
    const avgBullets = ok.length > 0
        ? (ok.reduce((s, r) => s + r.bulletCount, 0) / ok.length).toFixed(1)
        : '0';

    console.log(`\n  Total Questions: ${TEST_CORPUS.length}`);
    console.log(`  Successful:     ${ok.length}`);
    console.log(`  Failed:         ${failed.length}`);
    console.log(`  Avg Score:      ${avgScore}/10 ${typeof avgScore === 'string' && avgScore !== 'N/A' ? getGrade(parseFloat(avgScore)) : ''}`);
    console.log(`  Avg Latency:    ${avgLatency}ms`);
    console.log(`  Avg Word Count: ${avgWords}`);
    console.log(`  Avg Bullets:    ${avgBullets}`);

    // Per-question table
    console.log(`\n  ┌──────┬────────────┬────────┬────────┬───────┬──────────────────────────────────────┐`);
    console.log(`  │  #   │   Type     │ Score  │ Words  │ Blts  │ Question (truncated)                 │`);
    console.log(`  ├──────┼────────────┼────────┼────────┼───────┼──────────────────────────────────────┤`);

    results.forEach((r, i) => {
        const num = String(i + 1).padStart(4);
        const type = `${getCategoryEmoji(r.category)} ${r.category}`.padEnd(10);
        const score = r.error ? 'ERR'.padStart(6) : `${r.overall}/10`.padStart(6);
        const words = r.error ? '-'.padStart(6) : String(r.wordCount).padStart(6);
        const bullets = r.error ? '-'.padStart(5) : String(r.bulletCount).padStart(5);
        const qText = r.question.substring(0, 36).padEnd(36);
        console.log(`  │ ${num} │ ${type} │ ${score} │ ${words} │ ${bullets} │ ${qText} │`);
    });

    console.log(`  └──────┴────────────┴────────┴────────┴───────┴──────────────────────────────────────┘`);

    // Common issues
    const allIssues = ok.flatMap(r => r.issues);
    if (allIssues.length > 0) {
        const issueFreq: Record<string, number> = {};
        allIssues.forEach(issue => {
            const key = issue.replace(/\d+/g, 'N').substring(0, 70);
            issueFreq[key] = (issueFreq[key] || 0) + 1;
        });

        console.log(`\n  🔍 Common Issues (across ${ok.length} answers):`);
        Object.entries(issueFreq)
            .sort((a, b) => b[1] - a[1])
            .forEach(([issue, count]) => {
                console.log(`     ${count}x — ${issue}`);
            });
    }

    // Dimension averages
    if (ok.length > 0) {
        const dimNames = new Set<string>();
        ok.forEach(r => Object.keys(r.scores).forEach(k => {
            if ((r.scores as any)[k] !== undefined) dimNames.add(k);
        }));

        console.log(`\n  📈 Dimension Averages:`);
        for (const dim of dimNames) {
            const vals = ok
                .filter(r => (r.scores as any)[dim] != null)
                .map(r => (r.scores as any)[dim] as number);
            if (vals.length > 0) {
                const avg = (vals.reduce((a, b) => a + b, 0) / vals.length).toFixed(1);
                const bar = '█'.repeat(Math.round(parseFloat(avg))) + '░'.repeat(10 - Math.round(parseFloat(avg)));
                console.log(`     ${dim.padEnd(16)} ${bar} ${avg}/10`);
            }
        }
    }

    // Final verdict
    console.log(`\n${'═'.repeat(64)}`);
    const numericAvg = parseFloat(avgScore);
    if (!isNaN(numericAvg) && numericAvg >= 8) {
        console.log('  ✅ VERDICT: HR answers are high quality — ready for interviews!');
    } else if (!isNaN(numericAvg) && numericAvg >= 6) {
        console.log('  ⚠️  VERDICT: HR answers are decent but need prompt tuning.');
    } else {
        console.log('  ❌ VERDICT: HR answers need significant improvement.');
    }
    console.log('═'.repeat(64) + '\n');
}

main().catch((err) => {
    console.error('Fatal:', err);
    process.exit(1);
});
