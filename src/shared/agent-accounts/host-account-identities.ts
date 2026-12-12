/** Who an agent CLI on a host is signed in as, as a comparable key: no email, id or credential. */
export type HostAccountIdentity = {
  agent: 'claude' | 'codex'
  /** sha256 of agent and lowercased sign-in email: equal on two hosts exactly when the login is. */
  key: string
  /** Orca's saved account, or the CLI's own sign-in outside Orca (`system`). */
  source: 'managed' | 'system'
  /** New launches on that host use it. */
  selected: boolean
}

export type HostAccountIdentities = { identities: HostAccountIdentity[] }

/** The same login used on two hosts at once: each host refreshes it, and one of them signs out. */
export function sharedAccountIdentities(
  here: readonly HostAccountIdentity[],
  there: readonly HostAccountIdentity[]
): HostAccountIdentity[] {
  const local = new Set(here.map((identity) => identity.key))
  return there.filter((identity) => local.has(identity.key))
}
