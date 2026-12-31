import { useCallback } from 'react'
import type { BeginExternalPaneDrag } from '@/lib/pane-manager/pane-manager-types'
import { useAppStore } from '../../../../store/index'
import { detachTerminalPaneToTab, type TerminalPaneNewTabTarget } from './terminal-pane-tab-detach'
import { beginTerminalPaneTabDrag } from './terminal-pane-tab-drag'
import type { TerminalPaneGroups } from '../../controller/terminal-pane-groups'

/** Moving a pane out to a new tab: by dragging it onto a tab strip, or for another client. */
export function useTerminalPaneTabDetachActions({
  tabSurface,
  paneHost,
  persistence
}: Pick<TerminalPaneGroups, 'tabSurface' | 'paneHost' | 'persistence'>) {
  const { tabId, worktreeId } = tabSurface
  const { managerRef, paneCwdRef, paneTransportsRef } = paneHost
  const { persistLayoutSnapshot } = persistence
  const detachPaneToNewTab = useCallback(
    (sourcePaneId: number, target: TerminalPaneNewTabTarget) => {
      const sourceTransport = paneTransportsRef.current.get(sourcePaneId)
      const livePtyId = sourceTransport?.getPtyId() ?? null
      const sourcePaneCwd = paneCwdRef.current.get(sourcePaneId)
      return detachTerminalPaneToTab({
        livePtyId,
        getStore: useAppStore.getState,
        manager: managerRef.current,
        persistLayoutSnapshot,
        sourcePaneId,
        ...(sourcePaneCwd ? { sourcePaneCwd } : {}),
        sourceConnectPending: sourceTransport?.isConnectPending?.() ?? false,
        sourceTabId: tabId,
        targetGroupId: target.groupId,
        targetIndex: target.index,
        ...(target.targetTabId ? { targetTabId: target.targetTabId } : {}),
        worktreeId
      })
    },
    [persistLayoutSnapshot, tabId, worktreeId, managerRef, paneCwdRef, paneTransportsRef]
  )
  const beginExternalPaneDrag = useCallback<BeginExternalPaneDrag>(
    (sourcePaneId, refresh) => {
      const manager = managerRef.current
      const leafId = manager?.getLeafId(sourcePaneId)
      if (!manager || !leafId) {
        return null
      }
      const pty = () => paneTransportsRef.current.get(sourcePaneId)?.getPtyId() ?? null
      const ptyId = pty()
      return beginTerminalPaneTabDrag({
        worktreeId,
        tabId,
        leafId,
        ptyId,
        refresh,
        stillAttached: () =>
          manager === managerRef.current &&
          manager.getLeafId(sourcePaneId) === leafId &&
          pty() === ptyId,
        detach: (groupId, index) => {
          void detachPaneToNewTab(sourcePaneId, { groupId, index }).catch((error) =>
            console.warn('[terminal-pane-detach] move failed', error)
          )
        },
        detachToOwnTab: async (groupId) => {
          const detached = await detachPaneToNewTab(sourcePaneId, { groupId }).catch(() => null)
          return (
            useAppStore
              .getState()
              .unifiedTabsByWorktree[worktreeId]?.find((tab) => tab.entityId === detached?.tab.id)
              ?.id ?? null
          )
        }
      })
    },
    [detachPaneToNewTab, managerRef, paneTransportsRef, tabId, worktreeId]
  )

  return { beginExternalPaneDrag, detachPaneToNewTab }
}
