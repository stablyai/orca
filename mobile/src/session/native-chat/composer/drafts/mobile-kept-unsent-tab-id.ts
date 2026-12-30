const PREFIX = 'kept-unsent:'

// The few scopes that hold such a draft, so a tab list need not search every draft for them.
const keptScopes = new Set<string>()

/** Where a draft waits, saved like a tab's, while no tab shows its terminal or conversation. */
export const keptUnsentTabId = (key: string): string => `${PREFIX}${key}`

export function noteKeptUnsentScope(scope: string): void {
  if (scope.includes(`\0${PREFIX}`)) {
    keptScopes.add(scope)
  }
}

export const forgetKeptUnsentScope = (scope: string): boolean => keptScopes.delete(scope)

/** What each draft of a workspace waits for, by scope. */
export function keptUnsentKeys(hostId: string, worktreeId: string): [string, string][] {
  const prefix = `${hostId}\0${worktreeId}\0${PREFIX}`
  return [...keptScopes].flatMap((scope) =>
    scope.startsWith(prefix) ? [[scope, scope.slice(prefix.length)]] : []
  )
}

export const isKeptUnsentTabId = (tabId: string): boolean => tabId.startsWith(PREFIX)
