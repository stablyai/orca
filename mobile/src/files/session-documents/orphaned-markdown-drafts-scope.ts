import type { MobileSessionGroups } from '../../session/mobile-session-groups'

/** What draft recovery reads and moves on the session screen. */
export type OrphanedMarkdownDraftsScope = {
  route: Pick<MobileSessionGroups['route'], 'hostId' | 'worktreeId'>
  tabState: Pick<
    MobileSessionGroups['tabState'],
    | 'sessionTabsRef'
    | 'setSessionTabs'
    | 'activeSessionTabIdRef'
    | 'selectedSessionTabIdRef'
    | 'setActiveSessionTabId'
    | 'appliedSessionTabsRevisionRef'
  >
  documents: Pick<MobileSessionGroups['documents'], 'markdownDocsRef' | 'setMarkdownDocs'>
  selection: Pick<
    MobileSessionGroups['selection'],
    'activeSessionTabTypeRef' | 'switchSessionTabRef'
  >
}
