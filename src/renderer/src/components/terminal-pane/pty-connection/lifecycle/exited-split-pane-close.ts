import { runtimeEnvironmentIdUnlessTwin } from '@/lib/workspace/ownership/resolve-owner'
import { captureWorkspaceEmptiedReaction } from '@/lib/workspace/tabs/close/workspace-emptied-reaction'
import { expectPaneToClose } from '@/runtime/workspace-layout/intents/layout-owner-pane-intents'
import { useAppStore } from '@/store/index'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { runAsAutomaticDeselection } from '@/store/workspaces/selection/active-worktree-deselection-intent'
import { makePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'
import { collectLeafIds } from '../../../../../../shared/workspace-layout/terminal-topology/terminal-pane-layout-tree'

const SOLE_PANE_EXIT_MAIN_FALLBACK_MS = 2_000

const keptOrRestartedByMain = (status: string | undefined): boolean =>
  status === 'exited' || status === 'starting' || status === 'resuming'

/** Layout-owner main closes exited panes; wait for its frame. False (the caller closes it now) for paired-server
 *  ownership, and when main's frame already dropped the pane (another client closed it): no later frame would. */
export function expectExitedSplitPaneClose(
  pane: {
    worktreeId: string
    tabId: string
    leafId: string | null
  },
  waitTeardowns?: (() => void)[]
): boolean {
  const state = useAppStore.getState()
  if (
    !pane.leafId ||
    runtimeEnvironmentIdUnlessTwin(state, pane.worktreeId) !== null ||
    !collectLeafIds(state.terminalLayoutsByTabId[pane.tabId]?.root).includes(pane.leafId)
  ) {
    return false
  }
  const paneKey = makePaneKey(pane.tabId, pane.leafId)
  if (keptOrRestartedByMain(state.terminalPaneStartsByPaneKey?.[paneKey]?.status)) {
    return true
  }
  const forgetClose = expectPaneToClose(pane.tabId, pane.leafId, 'exit')
  // Forget the pending close intent if main instead retains the pane (e.g. status: 'exited').
  const unsubscribe = subscribeAppStoreKeys(
    ['terminalLayoutsByTabId', 'terminalPaneStartsByPaneKey'],
    () => {
      const next = useAppStore.getState()
      const stillPresent = collectLeafIds(next.terminalLayoutsByTabId?.[pane.tabId]?.root).includes(
        pane.leafId!
      )
      if (!stillPresent) {
        cleanup(false)
        return
      }
      if (keptOrRestartedByMain(next.terminalPaneStartsByPaneKey?.[paneKey]?.status)) {
        cleanup(true)
      }
    }
  )
  const cleanup = (forget: boolean): void => {
    unsubscribe()
    if (forget) {
      forgetClose()
    }
    if (waitTeardowns) {
      const idx = waitTeardowns.indexOf(teardown)
      if (idx !== -1) {
        waitTeardowns.splice(idx, 1)
      }
    }
  }
  const teardown = (): void => cleanup(true)
  waitTeardowns?.push(teardown)
  return true
}

/** Sole-pane equivalent: defer the close/keep ruling to main, with a bounded fallback if main never rules. */
export function expectExitedSolePaneClose(
  pane: {
    worktreeId: string
    tabId: string
    leafId: string | null
    exitedPtyId?: string
  },
  onFallback: () => void,
  waitTeardowns?: (() => void)[]
): boolean {
  const state = useAppStore.getState()
  if (
    !pane.leafId ||
    runtimeEnvironmentIdUnlessTwin(state, pane.worktreeId) !== null ||
    !state.tabsByWorktree?.[pane.worktreeId]?.some((tab) => tab.id === pane.tabId) ||
    !collectLeafIds(state.terminalLayoutsByTabId?.[pane.tabId]?.root).includes(pane.leafId)
  ) {
    return false
  }
  const paneKey = makePaneKey(pane.tabId, pane.leafId)
  if (keptOrRestartedByMain(state.terminalPaneStartsByPaneKey?.[paneKey]?.status)) {
    return true
  }
  const onEmptied = captureWorkspaceEmptiedReaction(pane.worktreeId)
  const forgetClose = expectPaneToClose(pane.tabId, pane.leafId, 'exit')
  let settled = false
  const finish = (forget: boolean): void => {
    if (settled) {
      return
    }
    settled = true
    clearTimeout(fallbackTimer)
    unsubscribe()
    if (forget) {
      forgetClose()
    }
    if (waitTeardowns) {
      const idx = waitTeardowns.indexOf(teardown)
      if (idx !== -1) {
        waitTeardowns.splice(idx, 1)
      }
    }
  }
  const teardown = (): void => finish(true)
  const unsubscribe = subscribeAppStoreKeys(
    ['tabsByWorktree', 'terminalLayoutsByTabId', 'terminalPaneStartsByPaneKey'],
    () => {
      const next = useAppStore.getState()
      const stillPresent = next.tabsByWorktree?.[pane.worktreeId]?.some(
        (tab) => tab.id === pane.tabId
      )
      if (!stillPresent) {
        finish(false)
        runAsAutomaticDeselection(onEmptied)
        return
      }
      const boundPtyId = next.terminalLayoutsByTabId?.[pane.tabId]?.ptyIdsByLeafId?.[pane.leafId!]
      if (
        (pane.exitedPtyId && boundPtyId && boundPtyId !== pane.exitedPtyId) ||
        keptOrRestartedByMain(next.terminalPaneStartsByPaneKey?.[paneKey]?.status)
      ) {
        finish(true)
      }
    }
  )
  const fallbackTimer = setTimeout(() => {
    finish(true)
    onFallback()
  }, SOLE_PANE_EXIT_MAIN_FALLBACK_MS)
  waitTeardowns?.push(teardown)
  return true
}
