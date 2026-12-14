// Which shared ACP servers a login change retires, by the login identity they run on.

export type AcpSharedServerRetireScope =
  | 'direct'
  | 'all'
  | 'auth'
  | { accountKey: string }
  | { exceptAccountKey: string }

/** Whether a process login identity falls under a login-invalidation retirement scope. */
export function matchesSharedServerRetireIdentity(
  accountKey: string | undefined,
  hasLoginRevision: boolean,
  scope: AcpSharedServerRetireScope
): boolean {
  if (scope === 'auth') {
    return true
  }
  if (scope === 'direct') {
    return hasLoginRevision
  }
  if (scope === 'all') {
    return accountKey !== undefined || hasLoginRevision
  }
  if ('accountKey' in scope) {
    return accountKey === scope.accountKey
  }
  return (accountKey !== undefined || hasLoginRevision) && accountKey !== scope.exceptAccountKey
}
