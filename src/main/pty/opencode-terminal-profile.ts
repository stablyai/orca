import { basename, dirname } from 'node:path'
import { z } from 'zod'

// Keep only the profile id with the process owner, which can outlive a desktop restart.
const profiles = new WeakMap<object, string>()

export function recordOpenCodeTerminalProfile(owner: object, env?: Record<string, string>): void {
  const home = env?.ORCA_DATA_ACCOUNT_DATA_HOME
  if (home && env.ORCA_DATA_ACCOUNT_PROVIDER === 'opencode' && home === env.XDG_DATA_HOME) {
    const id = basename(dirname(home))
    if (z.uuid().safeParse(id).success) {
      profiles.set(owner, id.toLowerCase())
    }
  }
}

export function openCodeTerminalProfile(owner: object): { openCodeProfileId?: string } {
  const id = profiles.get(owner)
  return id ? { openCodeProfileId: id } : {}
}
