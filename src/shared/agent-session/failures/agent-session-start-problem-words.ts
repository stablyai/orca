import type { AgentSessionFailureFact } from './agent-session-failure'
import {
  sayAgentSessionFailureEnglish,
  type AgentSessionFailureCopyId,
  type AgentSessionFailureSay
} from './agent-session-failure-copy'
import { agentSessionFailureDetailText } from './agent-session-failure-quoted-detail'
import type { AgentSessionStartProblem } from './agent-session-start-problem'

type StartProblemCopy = {
  problem?: AgentSessionFailureCopyId
  /** The one thing to do, ending in sending the message again. */
  step?: AgentSessionFailureCopyId
  /** `step` doesn't mention sending, so it also stands beside a Retry control. */
  stepAlways?: true
}

const COPY_OF_REASON = {
  programMissing: { problem: 'startProgramMissing', step: 'startProgramMissingStep' },
  notAllowed: { problem: 'startNotAllowed', step: 'startNotAllowedStep' },
  storageFull: { problem: 'startStorageFull', step: 'startStorageFullStep' },
  folderNotPrivate: { problem: 'startFolderNotPrivate', step: 'startFolderNotPrivateStep' },
  noAnswer: { problem: 'startNoAnswer', step: 'startNoAnswerStep' },
  serviceRestarted: { problem: 'startServiceRestarted' },
  modelProviderMissing: {
    problem: 'startModelProviderMissing',
    step: 'startModelProviderMissingStep',
    stepAlways: true
  },
  other: {}
} as const satisfies Record<AgentSessionStartProblem['reason'], StartProblemCopy>

/** What is wrong, then the step; `retry` stands in where there is no message to send again. */
export function startProblemSentences(
  { startProblem }: AgentSessionFailureFact,
  say: AgentSessionFailureSay,
  agent: { agent: string },
  retry: string[],
  sendsAgain: boolean
): string[] {
  const { problem, step, stepAlways }: StartProblemCopy = startProblem
    ? COPY_OF_REASON[startProblem.reason]
    : {}
  return [
    ...(problem ? [say(problem, { folder: startProblem?.folder })] : []),
    ...(step && (sendsAgain || stepAlways) ? [say(step, agent)] : retry)
  ]
}

/** What a chat shows under Details: the failure's detail, then what helps whoever runs the host. */
export function agentSessionFailureDetails(
  fact: AgentSessionFailureFact | undefined,
  say: AgentSessionFailureSay = sayAgentSessionFailureEnglish
): string | undefined {
  const { startProblem } = fact ?? {}
  return (
    [
      agentSessionFailureDetailText(fact),
      ...(startProblem?.reason === 'noAnswer' ? [say('startNoAnswerHint')] : []),
      ...(startProblem?.serverLog ? [say('startServerLog')] : [])
    ]
      .filter(Boolean)
      .join('\n') || undefined
  )
}
