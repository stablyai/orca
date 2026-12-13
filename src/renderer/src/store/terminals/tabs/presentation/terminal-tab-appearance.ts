import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type { TerminalTab } from '../../../../../../shared/workspace-layout/terminal-tab-types'
import { replaceTabBuckets } from '@/store/record-transitions/keyed-record-transitions'
import { getTerminalTabOwnerWorktreeIds } from '../../ownership/terminal-tab-owner-index'
import { scheduleRuntimeGraphSync } from '@/runtime/sync-runtime-graph/graph-sync-scheduler'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { ownWorkspaceKeys } from '@/lib/workspace/ownership/own-workspace-entries'
import { resolveTerminalWorktreeRoute } from '@/lib/workspace/ownership/terminal-worktree-route'
import type { TerminalSlice, TerminalStoreGet, TerminalStoreSet } from '../../terminal-state'
import { findRenamableUnifiedTab } from './renamable-unified-tab'
import { captureStructuredChatRename } from '@/runtime/native-chat/naming/structured-chat-rename-action'
import { syncLocalClaudeSessionName } from '@/runtime/hosted-terminals/actions/claude-session-name-sync'

function patchTerminalTabAppearance(
  set: TerminalStoreSet,
  tabId: string,
  patch: Partial<Pick<TerminalTab, 'customTitle' | 'color'>>
): boolean {
  let patched = false
  set((s) => {
    const owners = [...getTerminalTabOwnerWorktreeIds(s.tabsByWorktree, tabId)]
    if (owners.length === 0) {
      return s
    }
    patched = true
    return {
      tabsByWorktree: replaceTabBuckets(
        s.tabsByWorktree,
        owners.map(
          (wId) =>
            [
              wId,
              s.tabsByWorktree[wId].map((t) => (t.id === tabId ? { ...t, ...patch } : t))
            ] as const
        )
      )
    }
  })
  return patched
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
      if (patchTerminalTabAppearance(set, tabId, { customTitle: title })) {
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
              () => {
                get().setTabCustomLabel(item.id, title, opts)
                return true
              },
              action
            )
          )
          .catch((error) => {
            console.warn('[structured-chat-rename] rename did not start', error)
            toast.error(
              translate('components.tab.bar.chatRename.failed', "Couldn't rename this chat")
            )
          })
          .finally(action.finish)
      } else {
        if (item) {
          get().setTabCustomLabel(item.id, title, opts)
        }
        const nextState = get()
        const owningWorktreeId = item
          ? ownWorkspaceKeys(nextState.unifiedTabsByWorktree).find((wId) =>
              (nextState.unifiedTabsByWorktree[wId] ?? []).some((entry) => entry.id === item.id)
            )
          : [...getTerminalTabOwnerWorktreeIds(nextState.tabsByWorktree, tabId)][0]
        if (
          (item || owningWorktreeId) &&
          !runtimeEnvironmentIdOrLocalUnlessTwin(nextState, owningWorktreeId)
        ) {
          syncLocalClaudeSessionName(tabId, title)
        }
      }
    },
    setTabColor: (tabId, color, opts) => {
      patchTerminalTabAppearance(set, tabId, { color })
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
