import type {
  AgentSessionStartProblem,
  AgentSessionStartProblemReason
} from '#shared/agent-session/failures/agent-session-start-problem'
import type { ProviderSpawnAbsence } from '../provider-process/provider-executable-missing'

/** Why the daemon started no agent, as its reply or error said it. */
export type ProviderRelayRefusal = {
  code: string
  message?: string
  absence?: ProviderSpawnAbsence | null
}

const REASON_OF_CODE = new Map<string, AgentSessionStartProblemReason>([
  ['ENOENT', 'programMissing'],
  ['EACCES', 'notAllowed'],
  ['EPERM', 'notAllowed'],
  ['ENOSPC', 'diskFull'],
  ['EDQUOT', 'diskFull']
])

export function providerRelayStartProblem({
  code,
  message = ''
}: ProviderRelayRefusal): AgentSessionStartProblem {
  const reason =
    REASON_OF_CODE.get(code) ??
    (message.includes('is not private') ? 'folderNotPrivate' : undefined) ??
    (message === 'Provider ownership startup timed out' ? 'noAnswer' : 'other')
  // Only a server without a window keeps that log.
  return { reason, ...(process.versions.electron ? {} : { serverLog: true as const }) }
}
