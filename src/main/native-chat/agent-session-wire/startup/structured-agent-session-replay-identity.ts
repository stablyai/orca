import type { AgentSessionAccountHome as Home } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
// Replay pins are in-process objects, retained unchanged for the lifetime of the journaled send.
const identities = new WeakMap<Home, () => boolean>()
export function bindReplayAccountIdentity(home: Home, current: () => boolean): Home {
  // Keep clones fail-closed while ordinary provider retry homes remain unmarked.
  Object.defineProperty(home, 'replayIdentityRequired', { value: true, enumerable: true })
  identities.set(home, current)
  return home
}
export function replayAccountIdentityCurrent(home: Home, required = false): boolean {
  const marked = 'replayIdentityRequired' in home && home.replayIdentityRequired === true
  return identities.get(home)?.() ?? !(required || marked)
}

export function hasReplayAccountIdentity(home: Home | undefined): boolean {
  return home !== undefined && identities.has(home)
}
