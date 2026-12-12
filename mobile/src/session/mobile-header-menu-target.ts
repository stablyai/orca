import type { MobileSessionTab } from './tabs/mobile-session-tabs'

/** Pinned tab identity captured when the session header menu opens (`null` when opened with no active tab). */
export type MobileSessionHeaderMenuTarget = {
  readonly scopeKey: string
  readonly tabId: string | null
}

export type ResolvedMobileSessionHeaderMenu = {
  readonly visible: boolean
  readonly tab: MobileSessionTab | null
  /** True when the pinned scope or tab stopped matching and the stored target should be cleared. */
  readonly stale: boolean
}

export function mobileSessionHeaderMenuScopeKey(
  hostId: string | null | undefined,
  worktreeId: string,
  executionHost?: string
): string {
  return `${hostId ?? ''}\0${executionHost ?? ''}\0${worktreeId}`
}

/** Resolve an open header menu against its pinned tab so host tab switches cannot silently retarget actions. */
export function resolveMobileSessionHeaderMenu(args: {
  target: MobileSessionHeaderMenuTarget | null
  scopeKey: string
  activeSessionTabId: string | null
  sessionTabs: readonly MobileSessionTab[]
}): ResolvedMobileSessionHeaderMenu {
  const { target, scopeKey, activeSessionTabId, sessionTabs } = args
  if (!target) {
    return { visible: false, tab: null, stale: false }
  }
  if (target.scopeKey !== scopeKey) {
    return { visible: false, tab: null, stale: true }
  }
  if (target.tabId === null) {
    return { visible: true, tab: null, stale: false }
  }
  if (target.tabId !== activeSessionTabId) {
    return { visible: false, tab: null, stale: true }
  }
  const tab = sessionTabs.find((candidate) => candidate.id === target.tabId) ?? null
  if (!tab) {
    return { visible: false, tab: null, stale: true }
  }
  return { visible: true, tab, stale: false }
}
