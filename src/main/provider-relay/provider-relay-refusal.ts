import { stat } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import type {
  AgentSessionStartProblem,
  AgentSessionStartProblemReason
} from '#shared/agent-session/failures/agent-session-start-problem'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import type { ProviderSpawnAbsence } from '../provider-process/provider-executable-missing'

/** Why the daemon started no agent, as its reply or error said it. */
export type ProviderRelayRefusal = {
  code: string
  message?: string
  absence?: ProviderSpawnAbsence | null
}

/** `providerSpawnAbsence` without its sync reads: this runs on the app's main thread. */
export async function providerRelaySpawnAbsence(
  { code }: ProviderRelayRefusal,
  command: string,
  cwd: string
): Promise<ProviderSpawnAbsence | null> {
  if (code !== 'ENOENT') {
    return null
  }
  const gone = (path: string) => stat(path).then(() => false, isDefinitiveAbsence)
  if (await gone(cwd)) {
    return 'launchFolder'
  }
  return !isAbsolute(command) || (await gone(command)) ? 'executable' : null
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
