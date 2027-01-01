import type { RuntimeMobileSessionTabsRemovedResult } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { ClientHostedPageReconciliationWindow } from '../../browser/client-pages/client-hosted-page-reconciliation-window'
import type { ClientSessionTabSelectionStore } from '../../client/navigation/client-session-tab-selection'
import type { SavedConversationTitlePublisher } from '../chat/saved-conversation-title-publication'
import { toWireTabList } from '../person/person-workspace-target'
import type { ClosedTabReopenStack } from '../reopen/closed-tab-reopen-stack'
import type { MobileSessionTabListeners } from './mobile-session-tab-listeners'
import type { SessionTabListsDeps } from './session-tab-lists-contract'
import type { SessionTabsPublication } from './session-tabs-publication'

type RemovedTabListMemory = {
  readonly listeners: MobileSessionTabListeners
  readonly publication: SessionTabsPublication
  readonly conversationTitles: SavedConversationTitlePublisher
  readonly selections: ClientSessionTabSelectionStore
  readonly hostedPages: ClientHostedPageReconciliationWindow
  readonly closedTabs: ClosedTabReopenStack
}

/** Tells clients a workspace's tab list is gone, and forgets what was kept beside it. */
export class RemovedTabLists {
  constructor(
    private readonly deps: Pick<SessionTabListsDeps, 'browser' | 'agents' | 'sidebar'>,
    private readonly memory: RemovedTabListMemory
  ) {}

  announce(worktreeId: string): void {
    const { conversationTitles, selections, hostedPages, closedTabs } = this.memory
    this.deps.browser.cancelBrowserMetadataChanges(worktreeId)
    conversationTitles.forgetWorkspace(worktreeId)
    this.deps.agents.agentProjections.senders.retireScope(worktreeId)
    this.tellListeners(worktreeId)
    hostedPages.forgetWorktree(worktreeId)
    selections.forgetWorktree(worktreeId)
    this.deps.sidebar().sidebarFacts?.workspaceActivity.refreshWorkspaces([worktreeId])
    closedTabs.drop(worktreeId)
  }

  private tellListeners(worktreeId: string): void {
    const { listeners, publication, selections } = this.memory
    const removed = removedTabList(worktreeId)
    const changeSequence = publication.nextSequence()
    // A teammate's own workspace goes out as their Home, to their devices alone.
    const { frame, list } = toWireTabList(removed)
    for (const subscription of listeners.select(frame.worktree, undefined, undefined, list)) {
      // An earlier listener can end this one.
      if (!listeners.has(subscription)) {
        continue
      }
      const projected = selections.project(removed, subscription.clientNavigationId)
      subscription.listener(toWireTabList(projected).frame, changeSequence)
    }
  }
}

export function removedTabList(worktreeId: string): RuntimeMobileSessionTabsRemovedResult {
  return {
    worktree: worktreeId,
    publicationEpoch: `removed:${Date.now().toString(36)}`,
    snapshotVersion: 0,
    removed: true,
    activeGroupId: null,
    activeTabId: null,
    activeTabType: null,
    tabs: []
  }
}
