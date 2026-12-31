import { basename, dirname } from 'node:path'
import type { IPtyProvider } from '../providers/pty/provider-contract'

// Matches Zod v4's z.uuid() (RFC 4122 versions 1-8 plus nil/max UUIDs) without pulling zod into the daemon binary.
const UUID_RE =
  /^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$/

// Keep only the profile id with the process owner, which can outlive a desktop restart.
const profiles = new WeakMap<object, string>()

export function recordOpenCodeTerminalProfile(owner: object, env?: Record<string, string>): void {
  const home = env?.ORCA_DATA_ACCOUNT_DATA_HOME
  if (home && env.ORCA_DATA_ACCOUNT_PROVIDER === 'opencode' && home === env.XDG_DATA_HOME) {
    restoreOpenCodeTerminalProfile(owner, basename(dirname(home)))
  }
}

export function restoreOpenCodeTerminalProfile(owner: object, id?: string): void {
  if (typeof id === 'string' && UUID_RE.test(id)) {
    profiles.set(owner, id.toLowerCase())
  }
}

export function openCodeTerminalProfileId(owner: object): string | undefined {
  return profiles.get(owner)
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
