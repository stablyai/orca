import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import type { AgentSessionAccountHome as Home } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
// Replay pins are in-process objects, retained unchanged for the lifetime of the journaled send.
const identities = new WeakMap<
  Home,
  { current: () => Promise<boolean> | boolean; directory?: string }
>()
export function bindReplayAccountIdentity(
  home: Home,
  current: () => Promise<boolean> | boolean,
  directory?: string
): Home {
  // Keep clones fail-closed while ordinary provider retry homes remain unmarked.
  Object.defineProperty(home, 'replayIdentityRequired', { value: true, enumerable: true })
  identities.set(home, { current, directory })
  return home
}
export async function replayAccountIdentityCurrent(home: Home, required = false): Promise<boolean> {
  const marked = 'replayIdentityRequired' in home && home.replayIdentityRequired === true
  const entry = identities.get(home)
  return entry ? await entry.current() : !(required || marked)
}

export function hasReplayAccountIdentity(home: Home | undefined): boolean {
  return home !== undefined && identities.has(home)
}

export async function replayLaunchDirectoryMatches(
  home: Home,
  directory: string | undefined
): Promise<boolean> {
  const entry = identities.get(home)
  const original = entry?.directory
  return Boolean(
    original &&
    directory &&
    normalizeRuntimePathForComparison(original) === normalizeRuntimePathForComparison(directory) &&
    (await entry?.current())
  )
}
