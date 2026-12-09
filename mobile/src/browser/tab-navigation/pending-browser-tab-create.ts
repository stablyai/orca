import type { MobileSessionTab } from '../../session/tabs/mobile-session-tabs'

export type PendingBrowserCreateIntent = {
  readonly provisionalPageId: string
  readonly worktreeId: string
  readonly url: string
  readonly profileId: string | undefined
  readonly originActiveTabId: string | null
}

export type PendingBrowserFocusOrigin = {
  readonly pageId: string
  readonly originActiveTabId: string | null
}

export function findBrowserTabByPageId(
  tabs: readonly MobileSessionTab[] | null | undefined,
  browserPageId: string
): Extract<MobileSessionTab, { type: 'browser' }> | undefined {
  return tabs?.find(
    (tab): tab is Extract<MobileSessionTab, { type: 'browser' }> =>
      tab.type === 'browser' && tab.browserPageId === browserPageId
  )
}

export function matchesPendingBrowserCreateIntent(
  intent: PendingBrowserCreateIntent | null,
  candidate: { worktreeId: string; url: string; profileId: string | undefined }
): intent is PendingBrowserCreateIntent {
  return (
    intent !== null &&
    intent.worktreeId === candidate.worktreeId &&
    intent.url === candidate.url &&
    intent.profileId === candidate.profileId
  )
}

export function canAutoFocusCreatedBrowserTab(
  activeSessionTabId: string | null | undefined,
  originActiveTabId: string | null
): boolean {
  return (activeSessionTabId ?? null) === originActiveTabId
}
