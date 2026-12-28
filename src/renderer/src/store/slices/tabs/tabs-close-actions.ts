import { editorTabRetirement, shouldRememberEditorTab } from '../editor/tabs/editor-tab-retirement'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { AppState, AppStoreGet, AppStoreSet } from '../../types'
import { createDraftOverlay } from '../../status-transaction/draft-overlay'
import {
  landsOnEmptiedWorktree,
  emptiedWorktreeLandingPatch,
  landOnEmptiedWorktree
} from './tabs-empty-workspace'
import { retireNativeChatTab } from '@/runtime/native-chat/tab-retirement/native-chat-removed-tab-retirement'
import { releaseRemovedChatTabsLater } from '@/runtime/native-chat/tab-retirement/native-chat-removed-tab-releaser'
import { retireStructuredAgentSessionReadOwner } from '@/runtime/native-chat/session-read/structured-agent-session-read-owner-registry'
import { anotherChatTabInWorktree, closedChatPaneTabIds } from './closed-chat-pane-ownership'
import { closedChatRecording } from './recently-closed-chat-tabs'
import type { TabsSlice } from './tabs-slice-contract'
import { collapseWorktreeGroupLayout } from '../../../../../shared/workspace-layout/tab-groups/tab-group-layout-tree'
import { findGroupForTab, findTabAndWorktree } from './tab-group-state'
import { pickNextActiveTab, sanitizeRecentTabIds } from './tab-selection-history'
import { dedupeTabOrder } from '../../../../../shared/workspace-layout/tab-groups/tab-order'
import { buildActiveSurfacePatch } from './tabs-surface'
import { beginStructuredAgentSessionTabClose } from '@/runtime/native-chat/tab-retirement/structured-agent-session-tab-retirement'
import {
  hasStructuredAgentSessionLaunchCancellationTombstone,
  shouldRetainStructuredAgentSessionLaunchTab
} from '@/lib/agent-session/launch/structured-agent-session-launch-registry'
import { clearWebSessionFocusIntentIfMatches } from '@/runtime/web-session-tabs-sync/navigation/web-session-focus-intent'
import { clearPendingFrameDrawnFollow } from '@/runtime/web-session-tabs-sync/frame-drawn/frame-drawn-follow-intent'
import { ownsGlobalSelection } from '../../workspaces/selection/global-selection-owner'
import {
  structuredAgentSessionFocusOwner,
  structuredAgentSessionTargetForTab
} from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { omitRecordKeys } from '../worktrees/teardown/record-key-omission'
import { removeTabsAttention } from '../workspace-attention/subject-attention-transitions'
import { settleAttentionRemovedBy } from '../workspace-attention/attention-removal-follow-up'
import { isWslMovedFolderChat } from '../../repos/wsl-moved-folder-chats'
import { closeContentTabThroughLayoutOwner } from './content-tab-close-through-layout-owner'
import { isEditorTabContentType } from '../editor/tabs/editor-tab-content-type'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import { isTuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent-config'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { forgetDesktopCreatedServerTab } from '@/store/workspace-layout/frames/desktop-created-server-tabs'
import {
  replaceRecordEntries,
  replaceTabBuckets
} from '../../record-transitions/keyed-record-transitions'

export function createTabsCloseActions(
  set: AppStoreSet,
  get: AppStoreGet
): Pick<TabsSlice, 'closeUnifiedTab'> {
  return {
    closeUnifiedTab: (tabId, opts) => {
      const state = get()
      const found = findTabAndWorktree(state.unifiedTabsByWorktree, tabId)
      if (!found) {
        return null
      }
      const { tab, worktreeId } = found
      clearPendingFrameDrawnFollow(worktreeId)
      const retireEditor = opts?.editorRetirementHandled
        ? () => {}
        : editorTabRetirement(set, get, state, tab, {
            discardUnsavedDraft: opts?.discardUnsavedDraft
          })
      forgetDesktopCreatedServerTab(tab.id)
      forgetDesktopCreatedServerTab(tab.entityId)
      const group = findGroupForTab(state.groupsByWorktree, worktreeId, tab.groupId)
      // Why: a tab whose group record vanished must still close; its order is the worktree's tabs.
      const groupOrder =
        group?.tabOrder ?? (state.unifiedTabsByWorktree[worktreeId] ?? []).map((item) => item.id)

      if (tab.contentType === 'terminal' && !opts?.terminalRetirementHandled) {
        const dedupedGroupOrder = dedupeTabOrder(groupOrder)
        const wasLastTab =
          dedupeTabOrder(dedupedGroupOrder.filter((id) => id !== tabId)).length === 0
        // Why: unified-only hydrated tabs still own provider sessions without a legacy row, so retire every terminal close by entity id.
        get().closeTab(tab.entityId, { recordInteraction: opts?.recordInteraction })
        return { closedTabId: tabId, wasLastTab, worktreeId }
      }

      const dedupedGroupOrder = dedupeTabOrder(groupOrder)
      const remainingOrder = dedupeTabOrder(dedupedGroupOrder.filter((id) => id !== tabId))
      const wasLastTab = remainingOrder.length === 0
      const retainedChatView =
        tab.contentType === 'agent-session' &&
        opts?.preserveAgentSession &&
        anotherChatTabInWorktree(
          state,
          tab,
          worktreeId,
          (other) => other.executionHostId === tab.executionHostId
        )
      const userClosedChat =
        tab.contentType === 'agent-session' && opts?.recordClose === 'user' && !retainedChatView
      const recordClosedChat = closedChatRecording(get, tab, userClosedChat)
      if (tab.contentType === 'agent-session' && !retainedChatView) {
        const provisional =
          shouldRetainStructuredAgentSessionLaunchTab(worktreeId, tab.entityId) ||
          hasStructuredAgentSessionLaunchCancellationTombstone(worktreeId, tab.entityId)
        const target = structuredAgentSessionTargetForTab(state, tab)
        if (!tab.executionHostId || !target) {
          retireStructuredAgentSessionReadOwner(tab.entityId, null, tab.executionHostId ?? '')
        }
        if (target) {
          if (provisional) {
            clearWebSessionFocusIntentIfMatches(
              structuredAgentSessionFocusOwner(target),
              worktreeId,
              `agent-session:${tab.entityId}`
            )
          }
          beginStructuredAgentSessionTabClose({
            target,
            worktreeId,
            sessionId: tab.entityId,
            tabId: tab.id,
            provisional,
            layoutOwner: state,
            // Main's frames draw this machine's chats, so main opens it again; not a moved folder's.
            ...(target.kind === 'local' &&
            !isWslMovedFolderChat(state.wslMovedProjects, worktreeId, tab) &&
            tab.agentSessionAgent &&
            isTuiAgent(tab.agentSessionAgent)
              ? { reopen: reopenChatTab(worktreeId, tab.entityId, tab.agentSessionAgent) }
              : {})
          })
        } else {
          // Closing still removes the tab; no host can be named to stop its chat on.
          console.warn('[structured-agent-session] close found no owning host', tab.entityId)
        }
        // The unsent draft stays: it belongs to the conversation, which can be reopened from history.
      }
      const nextActiveTabId =
        group?.activeTabId === tabId
          ? wasLastTab
            ? null
            : pickNextActiveTab(
                dedupedGroupOrder,
                group.recentTabIds,
                tabId,
                state.unifiedTabsByWorktree[worktreeId]
              )
          : (group?.activeTabId ?? null)
      const nextRecentTabIds = sanitizeRecentTabIds(
        (group?.recentTabIds ?? []).filter((id) => id !== tabId),
        remainingOrder
      )
      const terminalEntityId = tab.contentType === 'terminal' ? tab.entityId : null

      const closeHere = (): void => {
        settleAttentionRemovedBy(set, get, () =>
          set((current) => {
            let closed: Tab | undefined
            const nextTabs = (current.unifiedTabsByWorktree[worktreeId] ?? []).filter((item) => {
              if (item.id !== tabId) {
                return true
              }
              closed = item
              return false
            })
            // Bulk closes bypass terminals.closeTab, so clear entity-keyed unread markers here too.
            const nextUnreadTerminalTabs = terminalEntityId
              ? omitRecordKeys(current.unreadTerminalTabs, [terminalEntityId])
              : current.unreadTerminalTabs
            // Why: a structured chat tab owns its markers directly; nothing else retires them.
            const structuredAttention =
              tab.contentType === 'agent-session'
                ? removeTabsAttention(current, [tabId], closedChatPaneTabIds(current, tab))
                : null
            let nextGroups = (current.groupsByWorktree[worktreeId] ?? []).map((candidate) =>
              candidate.id === group?.id
                ? {
                    ...candidate,
                    activeTabId: nextActiveTabId,
                    tabOrder: remainingOrder,
                    recentTabIds: nextRecentTabIds
                  }
                : candidate
            )
            let nextLayoutByWorktree = current.layoutByWorktree
            let nextActiveGroupIdByWorktree = current.activeGroupIdByWorktree
            const currentLayout = current.layoutByWorktree[worktreeId]
            if (group && wasLastTab && currentLayout && nextGroups.length > 1) {
              nextGroups = nextGroups.filter((candidate) => candidate.id !== group.id)
              const collapsed = collapseWorktreeGroupLayout(
                currentLayout,
                current.activeGroupIdByWorktree[worktreeId],
                group.id,
                nextGroups[0]?.id ?? null
              )
              nextLayoutByWorktree = replaceRecordEntries(current.layoutByWorktree, [
                [worktreeId, collapsed.layout]
              ])
              nextActiveGroupIdByWorktree = replaceRecordEntries(current.activeGroupIdByWorktree, [
                [worktreeId, collapsed.activeGroupId]
              ])
            }
            const nextUnifiedTabsByWorktree = replaceTabBuckets(current.unifiedTabsByWorktree, [
              [worktreeId, nextTabs]
            ])
            if (closed?.contentType === 'agent-session') {
              retireNativeChatTab(closed, nextUnifiedTabsByWorktree, current)
              releaseRemovedChatTabsLater([closed])
            }
            const nextGroupsByWorktree = replaceRecordEntries(current.groupsByWorktree, [
              [worktreeId, nextGroups]
            ])
            // Unwinding a failed create added no tab; preserve the original selection instead of landing on welcome.
            const emptiedWorktree =
              !opts?.preserveWorktreeSelection &&
              landsOnEmptiedWorktree(current, worktreeId, nextTabs.length)
            // A closed chat stays listed on its workspace, so closing it never leaves that.
            const shouldDeactivateWorktree = emptiedWorktree && !userClosedChat
            const patch = {
              unifiedTabsByWorktree: nextUnifiedTabsByWorktree,
              groupsByWorktree: nextGroupsByWorktree,
              layoutByWorktree: nextLayoutByWorktree,
              activeGroupIdByWorktree: nextActiveGroupIdByWorktree,
              // Avoid no-op unread allocations that wake full-state selectors.
              ...(nextUnreadTerminalTabs !== current.unreadTerminalTabs
                ? { unreadTerminalTabs: nextUnreadTerminalTabs }
                : {}),
              ...structuredAttention,
              // Why: closing the last tab can leave the worktree selected but render-empty, so write the landing-state fallback directly.
              ...(shouldDeactivateWorktree ? emptiedWorktreeLandingPatch(current, worktreeId) : {}),
              ...(!shouldDeactivateWorktree && ownsGlobalSelection(current, worktreeId)
                ? buildActiveSurfacePatch(
                    createDraftOverlay(current, {
                      unifiedTabsByWorktree: nextUnifiedTabsByWorktree,
                      groupsByWorktree: nextGroupsByWorktree,
                      layoutByWorktree: nextLayoutByWorktree,
                      activeGroupIdByWorktree: nextActiveGroupIdByWorktree
                    }),
                    worktreeId,
                    nextActiveGroupIdByWorktree[worktreeId] ?? null
                  )
                : {})
            }
            return patch
          })
        )
        if (userClosedChat && !opts?.preserveWorktreeSelection) {
          landOnEmptiedWorktree(set, get, worktreeId, true)
        }
      }
      // Main closes an editor, browser, chat, room or simulator tab first; its frame drops it.
      if (
        closeContentTabThroughLayoutOwner(get, tab, {
          nextActiveTabId,
          ...(isEditorTabContentType(tab.contentType)
            ? { recordClose: opts?.recordClose ?? editorTabReopenRecord(state, tab) }
            : {}),
          closeHere: () => {
            closeHere()
            retireEditor()
            recordClosedChat()
          },
          // An editor close lands through closeFile, which owns its content.
          ...(isEditorTabContentType(tab.contentType) || opts?.preserveWorktreeSelection
            ? {}
            : {
                landIfEmptied: () => landOnEmptiedWorktree(set, get, worktreeId, userClosedChat)
              }),
          // A chat tab owns its markers; nothing else retires them.
          ...(tab.contentType === 'agent-session'
            ? {
                closed: () => {
                  recordClosedChat()
                  settleAttentionRemovedBy(
                    set,
                    get,
                    // The tab is gone by now, so its chat's pane address is named here.
                    () =>
                      set((current) =>
                        removeTabsAttention(current, [tabId], closedChatPaneTabIds(current, tab))
                      ),
                    { before: state }
                  )
                }
              }
            : {}),
          ...(isEditorTabContentType(tab.contentType) ? { closed: retireEditor } : {})
        })
      ) {
        if (opts?.recordInteraction !== false) {
          get().recordFeatureInteraction?.('terminal-tabs')
        }
        return { closedTabId: tabId, wasLastTab, worktreeId }
      }
      closeHere()
      retireEditor()
      recordClosedChat()
      if (opts?.recordInteraction !== false) {
        get().recordFeatureInteraction?.('terminal-tabs')
      }
      return { closedTabId: tabId, wasLastTab, worktreeId }
    }
  }
}

/** Main opens the chat where it opens any chat this host lists: a host-kept chat comes back. */
function reopenChatTab(worktreeId: string, sessionId: string, agent: TuiAgent): () => void {
  return () =>
    void import('@/lib/agent-session/launch/structured-agent-session-launch-surface').then(
      ({ openStructuredAgentSessionProvisionalTab }) =>
        openStructuredAgentSessionProvisionalTab({
          worktreeId,
          executionHostId: LOCAL_EXECUTION_HOST_ID,
          sessionId,
          agent,
          activate: false
        })
    )
}

function editorTabReopenRecord(
  state: Pick<AppState, 'openFiles' | 'editorDrafts'>,
  tab: Pick<Tab, 'entityId'>
): 'user' | 'cleanup' {
  const file = state.openFiles.find((entry) => entry.id === tab.entityId)
  return file && !shouldRememberEditorTab(file, state.editorDrafts) ? 'cleanup' : 'user'
}
