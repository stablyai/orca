import { stat } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import {
  START_PROBLEM_FOLDER,
  type AgentSessionStartProblem
} from '#shared/agent-session/failures/agent-session-start-problem'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import type { ProviderSpawnAbsence } from '../provider-process/provider-executable-missing'

/** Why the daemon started no agent, as its reply or error said it. */
export type ProviderRelayRefusal = {
  code: string
  message?: string
  absence?: ProviderSpawnAbsence | null
  /** The agent's program, as the launch named it. */
  command?: string
}

/** `providerSpawnAbsence` without its sync reads: this runs on the app's main thread. */
export async function providerRelaySpawnAbsence(
  refusal: ProviderRelayRefusal,
  command: string,
  cwd: string
): Promise<ProviderSpawnAbsence | null> {
  if (refusal.code !== 'ENOENT') {
    return null
  }
  const gone = (path: string) => stat(path).then(() => false, isDefinitiveAbsence)
  if (await gone(cwd)) {
    return 'launchFolder'
  }
  if (!namesProgram(refusal, command)) {
    return null
  }
  return !isAbsolute(command) || (await gone(command)) ? 'executable' : null
}

/** Else the start helper or systemd-run is what's missing, not something the agent needs. */
function namesProgram({ message }: ProviderRelayRefusal, command: string): boolean {
  return message === `spawn ${command} ENOENT`
}

/** The refusal's system error code: all of it that may reach a chat, as its text can name paths.
 *  An error the daemon threw arrives as its message alone, which Node starts with the code. */
export function providerRelayRefusalCode({ code, message = '' }: ProviderRelayRefusal) {
  return /^E[A-Z0-9]+$/.exec(code)?.[0] ?? /^(E[A-Z0-9]+): /.exec(message)?.[1]
}

const REASON_OF_CODE = new Map<string, AgentSessionStartProblem['reason']>([
  ['EACCES', 'notAllowed'],
  ['EPERM', 'notAllowed'],
  ['ENOSPC', 'storageFull'],
  ['EDQUOT', 'storageFull']
])

export function providerRelayStartProblem(refusal: ProviderRelayRefusal): AgentSessionStartProblem {
  const { message = '', command } = refusal
  const folder = /^Relay directory is not private: (.+)$/.exec(message)?.[1]
  const known =
    REASON_OF_CODE.get(providerRelayRefusalCode(refusal) ?? '') ??
    (command !== undefined && namesProgram(refusal, command) ? 'programMissing' : undefined) ??
    (message === 'Provider ownership startup timed out' ? 'noAnswer' : 'other')
  return {
    ...(folder && START_PROBLEM_FOLDER.test(folder)
      ? { reason: 'folderNotPrivate', folder }
      : { reason: known }),
    ...startProblemServerLog()
  }
}

/** Only a server without a window keeps that log. */
export function startProblemServerLog(): { serverLog?: true } {
  return process.versions.electron ? {} : { serverLog: true }
}
