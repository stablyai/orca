import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { normalizeTabColor } from '#shared/workspace-layout/tab-color'
import type { TerminalTab } from '../../../../../../shared/workspace-layout/terminal-tab-types'
import { replaceTabBuckets } from '@/store/record-transitions/keyed-record-transitions'
import { getTerminalTabOwnerWorktreeIds } from '../../ownership/terminal-tab-owner-index'
import { scheduleRuntimeGraphSync } from '@/runtime/sync-runtime-graph/graph-sync-scheduler'
import { resolveTerminalWorktreeRoute } from '@/lib/workspace/ownership/terminal-worktree-route'
import type { TerminalSlice } from '../../terminal-state'
import { findColorableUnifiedTab, findRenamableUnifiedTab } from './renamable-unified-tab'
import { captureStructuredChatRename } from '@/runtime/native-chat/naming/structured-chat-rename-action'
import type { AppStoreGet, AppStoreSet } from '../../../types'

function patchTerminalTabAppearance(
  set: AppStoreSet,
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
  set: AppStoreSet,
  get: AppStoreGet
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
      } else if (item) {
        get().setTabCustomLabel(item.id, title, opts)
      }
    },
    setTabColor: (tabId, color, opts) => {
      const normalized = color === null ? null : normalizeTabColor(color)
      if (color !== null && normalized === null) {
        return
      }
      patchTerminalTabAppearance(set, tabId, { color: normalized })
      const item = findColorableUnifiedTab(get().unifiedTabsByWorktree, tabId)
      if (item) {
        get().setUnifiedTabColor(item.id, normalized, opts)
        // Why: host-authoritative for remote-server tabs, so mirror it; room tabs aren't host rows (tab_not_found).
        const state = get()
        const owningWorktreeId = Object.keys(state.unifiedTabsByWorktree).find((wId) =>
          (state.unifiedTabsByWorktree[wId] ?? []).some((entry) => entry.id === item.id)
        )
        if (
          item.contentType !== 'room' &&
          owningWorktreeId &&
          resolveTerminalWorktreeRoute(state, owningWorktreeId)?.runtimeEnvironmentId
        ) {
          void import('@/runtime/hosted-terminals/actions/web-runtime-tab-properties').then(
            ({ setWebRuntimeTabProps }) =>
              setWebRuntimeTabProps({
                worktreeId: owningWorktreeId,
                tabId: item.id,
                color: normalized
              })
          )
        }
      }
    }
  }
}
