import {
  sayAgentSessionFailureEnglish,
  type AgentSessionFailureCopyId,
  type AgentSessionFailureSay
} from './agent-session-failure-copy'
import type { AgentSessionPromptAnswerProblem } from './agent-session-prompt-answer-problem'

const PROBLEM_COPY_ID: Record<AgentSessionPromptAnswerProblem['kind'], AgentSessionFailureCopyId> =
  {
    invalidDate: 'promptAnswerInvalidDate',
    invalidDateTime: 'promptAnswerInvalidDateTime',
    invalidValue: 'promptAnswerInvalidValue'
  }

export function promptAnswerProblemSentence(
  problem: AgentSessionPromptAnswerProblem,
  say: AgentSessionFailureSay = sayAgentSessionFailureEnglish
): string {
  return say(PROBLEM_COPY_ID[problem.kind], { field: problem.field })
}
