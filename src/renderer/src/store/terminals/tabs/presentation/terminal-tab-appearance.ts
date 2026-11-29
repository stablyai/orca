import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { TerminalTab } from '../../../../../../shared/workspace-layout/terminal-tab-types'
import { replaceTabBuckets } from '@/store/record-transitions/keyed-record-transitions'
import { getTerminalTabOwnerWorktreeIds } from '../../ownership/terminal-tab-owner-index'
import { scheduleRuntimeGraphSync } from '@/runtime/sync-runtime-graph/graph-sync-scheduler'
import { resolveTerminalWorktreeRoute } from '@/lib/workspace/ownership/terminal-worktree-route'
import type { TerminalSlice, TerminalStoreGet, TerminalStoreSet } from '../../terminal-state'
import { findRenamableUnifiedTab } from './renamable-unified-tab'
import { captureStructuredChatRename } from '@/runtime/native-chat/naming/structured-chat-rename-action'

export type TabAppearancePatch = {
  terminal?: Partial<Pick<TerminalTab, 'customTitle' | 'color'>>
  unified?: Partial<Pick<Tab, 'customLabel' | 'color'>>
}

/** Pure local store patch for tab appearance fields; returns whether any terminal row changed. */
export function drawTabAppearanceInStore(
  set: TerminalStoreSet,
  tabId: string,
  patch: TabAppearancePatch
): boolean {
  let patchedTerminal = false
  set((s) => {
    const owners = patch.terminal
      ? [...getTerminalTabOwnerWorktreeIds(s.tabsByWorktree, tabId)]
      : []
    const tabsByWorktree =
      patch.terminal && owners.length > 0
        ? replaceTabBuckets(
            s.tabsByWorktree,
            owners.map(
              (wId) =>
                [
                  wId,
                  s.tabsByWorktree[wId].map((t) =>
                    t.id === tabId ? { ...t, ...patch.terminal } : t
                  )
                ] as const
            )
          )
        : null
    patchedTerminal = tabsByWorktree !== null
    const item = patch.unified ? findRenamableUnifiedTab(s.unifiedTabsByWorktree, tabId) : undefined
    const unifiedTabsByWorktree =
      patch.unified && item
        ? replaceTabBuckets(s.unifiedTabsByWorktree, [
            [
              item.worktreeId,
              (s.unifiedTabsByWorktree[item.worktreeId] ?? []).map((entry) =>
                entry.id === item.id ? { ...entry, ...patch.unified } : entry
              )
            ]
          ])
        : null
    if (!tabsByWorktree && !unifiedTabsByWorktree) {
      return s
    }
    return {
      ...(tabsByWorktree ? { tabsByWorktree } : {}),
      ...(unifiedTabsByWorktree ? { unifiedTabsByWorktree } : {})
    }
  })
  return patchedTerminal
}

export function createTerminalTabAppearanceActions(
  set: TerminalStoreSet,
  get: TerminalStoreGet
): Pick<TerminalSlice, 'setTabCustomTitle' | 'setTabColor'> {
  return {
    setTabCustomTitle: (tabId, title, opts) => {
      // Why: a remote server's tab is named on that server, which republishes the name back here.
      const state = get()
      void import('@/runtime/hosted-terminals/actions/web-runtime-terminal-rename').then(
        ({ renameHostTerminalTab }) => renameHostTerminalTab(state, tabId, title)
      )
      if (drawTabAppearanceInStore(set, tabId, { terminal: { customTitle: title } })) {
        scheduleRuntimeGraphSync()
      }
      const item = findRenamableUnifiedTab(get().unifiedTabsByWorktree, tabId)
      if (item?.contentType === 'agent-session') {
        const action = captureStructuredChatRename(get, item)
        void import('@/runtime/native-chat/naming/structured-chat-rename')
          .then(({ renameStructuredChatTab }) =>
            renameStructuredChatTab(
              get,
              item,
              title,
              opts,
              () => get().setTabCustomLabel(item.id, title, opts),
              action
            )
          )
          .finally(action.finish)
      } else if (item) {
        get().setTabCustomLabel(item.id, title, opts)
      }
    },
    setTabColor: (tabId, color, opts) => {
      drawTabAppearanceInStore(set, tabId, { terminal: { color } })
      const item = findRenamableUnifiedTab(get().unifiedTabsByWorktree, tabId)
      if (item) {
        get().setUnifiedTabColor(item.id, color, opts)
        // Why: tab color is host-authoritative for remote-server tabs; mirror it so it persists instead of reverting on the next snapshot.
        const state = get()
        const owningWorktreeId = Object.keys(state.unifiedTabsByWorktree).find((wId) =>
          (state.unifiedTabsByWorktree[wId] ?? []).some((entry) => entry.id === item.id)
        )
        if (
          owningWorktreeId &&
          resolveTerminalWorktreeRoute(state, owningWorktreeId)?.runtimeEnvironmentId
        ) {
          void import('@/runtime/hosted-terminals/actions/web-runtime-tab-properties').then(
            ({ setWebRuntimeTabProps }) =>
              setWebRuntimeTabProps({ worktreeId: owningWorktreeId, tabId: item.id, color })
          )
        }
      }
    }
  }
}
