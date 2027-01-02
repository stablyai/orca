const REASONS = [
  'programMissing',
  'notAllowed',
  'storageFull',
  'folderNotPrivate',
  'noAnswer',
  'serviceRestarted',
  'modelProviderMissing',
  /** No cause is certain; an error code, when there is one, stands under Details. */
  'other'
] as const

type AgentSessionStartProblemReason = (typeof REASONS)[number]

/** Why no agent started. */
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
  return REASONS.some((reason) => reason === value)
}
