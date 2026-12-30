import { basename, dirname } from 'node:path'
import { z } from 'zod'
import type { IPtyProvider } from '../providers/pty/provider-contract'

// Keep only the profile id with the process owner, which can outlive a desktop restart.
const profiles = new WeakMap<object, string>()

export function recordOpenCodeTerminalProfile(owner: object, env?: Record<string, string>): void {
  const home = env?.ORCA_DATA_ACCOUNT_DATA_HOME
  if (home && env.ORCA_DATA_ACCOUNT_PROVIDER === 'opencode' && home === env.XDG_DATA_HOME) {
    restoreOpenCodeTerminalProfile(owner, basename(dirname(home)))
  }
}

export function restoreOpenCodeTerminalProfile(owner: object, id?: string): void {
  if (id && z.uuid().safeParse(id).success) {
    profiles.set(owner, id.toLowerCase())
  }
}

export function openCodeTerminalProfile(owner: object): { openCodeProfileId?: string } {
  const id = profiles.get(owner)
  return id ? { openCodeProfileId: id } : {}
}

export async function checkOpenCodeTerminals(
  provider: Pick<IPtyProvider, 'listProcesses'> | null,
  accountId: string,
  titleFor: (id: string) => string | null | undefined
): Promise<void> {
  const processes = await provider?.listProcesses({ includeUnrouted: true }).catch(() => null)
  if (!processes) {
    throw new Error('Could not check running terminals. Try again.')
  }
  const terminal = processes.find((process) => process.openCodeProfileId === accountId)
  if (terminal) {
    const title = titleFor(terminal.id)
    const handle = terminal.terminalHandle || terminal.id
    throw new Error(
      `Close terminal ${title ? `“${title}” (${handle})` : handle} before removing this OpenCode account.`
    )
  }
}
