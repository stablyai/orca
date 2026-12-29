import type { AgentSessionFailureFact } from './agent-session-failure'
import type {
  AgentSessionFailureCopyId,
  AgentSessionFailureSay
} from './agent-session-failure-copy'
import { quotedProviderDetail } from './agent-session-failure-quoted-detail'

const COPY_OF_REASON = {
  programMissing: 'startProgramMissing',
  notAllowed: 'startNotAllowed',
  diskFull: 'startDiskFull',
  folderNotPrivate: 'startFolderNotPrivate',
  noAnswer: 'startNoAnswer',
  serviceRestarted: 'startServiceRestarted',
  /** Only the technical detail says why. */
  other: 'startOther'
} as const satisfies Record<string, AgentSessionFailureCopyId>

export type AgentSessionStartProblemReason = keyof typeof COPY_OF_REASON

/** Why Orca's background service started no agent. */
export type AgentSessionStartProblem = {
  reason: AgentSessionStartProblemReason
  /** The host is a server, whose log file holds more. */
  serverLog?: true
}

/** `value` as a reader meets it; undefined when its reason is newer than this build. */
export function readAgentSessionStartProblem(value: unknown): AgentSessionStartProblem | undefined {
  if (typeof value !== 'object' || value === null || !('reason' in value)) {
    return undefined
  }
  const { reason } = value
  return typeof reason === 'string' && isReason(reason)
    ? { reason, ...('serverLog' in value && value.serverLog === true ? { serverLog: true } : {}) }
    : undefined
}

function isReason(value: string): value is AgentSessionStartProblemReason {
  return Object.hasOwn(COPY_OF_REASON, value)
}

export function startProblemSentences(
  { startProblem, detail }: AgentSessionFailureFact,
  say: AgentSessionFailureSay,
  agent: { agent: string }
): string[] {
  if (!startProblem) {
    return []
  }
  return [
    say(COPY_OF_REASON[startProblem.reason], {
      ...agent,
      detail: quotedProviderDetail(detail?.text ?? '')
    })
  ]
}
