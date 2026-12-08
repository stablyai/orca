/** Pinned tab identity captured when the session header menu opens (`null` when opened with no active tab). */
export type MobileSessionHeaderMenuTarget = {
  readonly scopeKey: string
  readonly tabId: string | null
}

export function mobileSessionHeaderMenuScopeKey(
  hostId: string | null | undefined,
  worktreeId: string
): string {
  return `${hostId ?? ''}\0${worktreeId}`
}
