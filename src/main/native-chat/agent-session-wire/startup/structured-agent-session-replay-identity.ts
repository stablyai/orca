import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import type { AgentSessionAccountHome as Home } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
// Replay pins are in-process objects, retained unchanged for the lifetime of the journaled send.
const identities = new WeakMap<Home, { current: () => boolean; directory?: string }>()
export function bindReplayAccountIdentity(
  home: Home,
  current: () => boolean,
  directory?: string
): Home {
  // Keep clones fail-closed while ordinary provider retry homes remain unmarked.
  Object.defineProperty(home, 'replayIdentityRequired', { value: true, enumerable: true })
  identities.set(home, { current, directory })
  return home
}
export function replayAccountIdentityCurrent(home: Home, required = false): boolean {
  const marked = 'replayIdentityRequired' in home && home.replayIdentityRequired === true
  return identities.get(home)?.current() ?? !(required || marked)
}

export function hasReplayAccountIdentity(home: Home | undefined): boolean {
  return home !== undefined && identities.has(home)
}

export function replayLaunchDirectoryMatches(home: Home, directory: string | undefined): boolean {
  const original = identities.get(home)?.directory
  return Boolean(
    original &&
    directory &&
    normalizeRuntimePathForComparison(original) === normalizeRuntimePathForComparison(directory) &&
    identities.get(home)?.current()
  )
}
