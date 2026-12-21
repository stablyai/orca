import type { AgentSessionAccountHome as Home } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
// Replay pins are in-process objects, retained unchanged for the lifetime of the journaled send.
const identities = new WeakMap<Home, () => boolean>()
export function bindReplayAccountIdentity(home: Home, current: () => boolean): Home {
  identities.set(home, current)
  return home
}
export function replayAccountIdentityCurrent(home: Home, required = false): boolean {
  return identities.get(home)?.() ?? !required
}
