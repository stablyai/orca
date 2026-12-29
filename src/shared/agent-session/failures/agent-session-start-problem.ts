import type { AgentSessionFailureFact } from './agent-session-failure'
import type {
  AgentSessionFailureCopyId,
  AgentSessionFailureSay
} from './agent-session-failure-copy'

const COPY_OF_REASON = {
  programMissing: 'startProgramMissing',
  notAllowed: 'startNotAllowed',
  storageFull: 'startStorageFull',
  folderNotPrivate: 'startFolderNotPrivate',
  noAnswer: 'startNoAnswer',
  serviceRestarted: 'startServiceRestarted',
  /** No cause is certain; an error code, when there is one, stands under Details. */
  other: 'startOther'
} as const satisfies Record<string, AgentSessionFailureCopyId>

type AgentSessionStartProblemReason = keyof typeof COPY_OF_REASON

/** Why Orca's background service started no agent. */
export type AgentSessionStartProblem = {
  reason: AgentSessionStartProblemReason
  /** On `folderNotPrivate`: the folder, inside Orca's data folder. */
  folder?: string
  /** The host is a server, whose log file holds more. */
  serverLog?: true
}

/** Only Orca's own folder names, so no path of the host's reaches a chat. */
export const START_PROBLEM_FOLDER = /^daemon\/(?:relay\/)?chat-relay(?:\/provider-processes)?$/

/** `value` as a reader meets it; undefined when its reason is newer than this build. */
export function readAgentSessionStartProblem(value: unknown): AgentSessionStartProblem | undefined {
  if (typeof value !== 'object' || value === null || !('reason' in value)) {
    return undefined
  }
  const { reason } = value
  const folder =
    'folder' in value && typeof value.folder === 'string' && START_PROBLEM_FOLDER.test(value.folder)
      ? value.folder
      : undefined
  if (
    typeof reason !== 'string' ||
    !isReason(reason) ||
    (reason === 'folderNotPrivate' && !folder)
  ) {
    return undefined
  }
  return {
    reason,
    ...(folder ? { folder } : {}),
    ...('serverLog' in value && value.serverLog === true ? { serverLog: true } : {})
  }
}

function isReason(value: string): value is AgentSessionStartProblemReason {
  return Object.hasOwn(COPY_OF_REASON, value)
}

export function startProblemSentences(
  { startProblem, detail }: AgentSessionFailureFact,
  say: AgentSessionFailureSay,
  agent: { agent: string }
): string[] {
  return !startProblem || (startProblem.reason === 'other' && !detail)
    ? []
    : [say(COPY_OF_REASON[startProblem.reason], { ...agent, folder: startProblem.folder })]
}
