import { isQuestionSync } from "../src/lib/question-detector";

type Case = {
  name: string;
  parts: string[];
  expectedFinalQuestion: boolean;
};

const cases: Case[] = [
  {
    name: "Java/OOP continuation",
    parts: ["Can you explain in a Java", "OOPS concepts"],
    expectedFinalQuestion: true,
  },
  {
    name: "behavioral continuation",
    parts: ["Tell me about a time", "when you disagreed with a teammate"],
    expectedFinalQuestion: true,
  },
  {
    name: "technical continuation",
    parts: ["Could you walk me through", "how you would design a scalable API"],
    expectedFinalQuestion: true,
  },
  {
    name: "experience continuation",
    parts: ["Can you describe a challenging project", "and how you handled it"],
    expectedFinalQuestion: true,
  },
  {
    name: "direct question",
    parts: ["What tools do you work with?"],
    expectedFinalQuestion: true,
  },
  {
    name: "acknowledgement is not a question",
    parts: ["Right?"],
    expectedFinalQuestion: false,
  },
];

let failures = 0;
for (const testCase of cases) {
  const partialResults = testCase.parts.map((part) => isQuestionSync(part));
  const combined = testCase.parts.join(" ");
  const finalResult = isQuestionSync(combined);
  const passed = finalResult.isQuestion === testCase.expectedFinalQuestion;

  console.log(
    `${passed ? "PASS" : "FAIL"} ${testCase.name}: ` +
      `final=${finalResult.isQuestion} score=${finalResult.score} text="${combined}"`,
  );
  console.log(
    `  fragments: ${partialResults.map((result, index) => `${index + 1}:${result.isQuestion}`).join(", ")}`,
  );

  if (!passed) failures++;
}

if (failures > 0) {
  throw new Error(`${failures} question assembly case(s) failed`);
}

console.log(`\n${cases.length} question assembly cases passed.`);
