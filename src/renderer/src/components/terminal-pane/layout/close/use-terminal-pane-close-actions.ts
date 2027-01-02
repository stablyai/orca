import { captureTerminalPaneNoticeRetirement } from '../../mounting/terminal-pane-notice-retirement'
import { useTerminalSelectionSearch } from '../../search/use-terminal-selection-search'
import { useCallback, useEffect, useRef } from 'react'
import { onActiveTerminalPaneCloseRequest } from './request-active-terminal-pane-close'
import { registerMountedTerminalLeafCloser } from './mounted-terminal-leaf-close-registry'
import { closeTerminalTab } from '../../../terminal/tab-lifecycle/terminal-tab-actions'
import { useAppStore } from '../../../../store/index'
import { retireUnboundRuntimeTerminalPane } from './retire-unbound-runtime-terminal-pane'
import { makePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { collectLayoutLeafIdsInOrder } from '#shared/workspace-layout/terminal-topology/terminal-pane-tree'
import type { TerminalLayoutSnapshot } from '#shared/workspace-layout/terminal-tab-types'
import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import { closeWebRuntimeTerminal } from '@/runtime/hosted-terminals/actions/web-runtime-terminal-close'
import { resolveLeafCloseCopyKind } from '../../../terminal/tab-lifecycle/terminal-close-copy-kind'
import { RUNNING_CLOSE_PROBE_TIMEOUT_MS } from '../../../terminal/tab-lifecycle/terminal-close-ptys'
import { probePtyRunningWork } from '../../../terminal/tab-lifecycle/pty-running-work-probe'
import { clearPaneTerminalError } from '../../errors/terminal-error-accumulation'
import type { TerminalPaneGroups } from '../../controller/terminal-pane-groups'
import { retireUnboundIpcTerminalPane } from './retire-unbound-ipc-terminal-pane'
import { capturePendingTerminalPaneClose } from './terminal-pane-close-admission'
import { commitTerminalSurfaceClose } from '@/store/terminals/retirement/terminal-surface-close-intent'
import { noteAgentLaunchPaneClosedByUser } from '../../../../lib/agent-session/launch/pane/agent-launch-pane-closes'
import { sendUserPaneCloseToLayoutOwner } from './layout-owner-pane-close-command'
import { planTerminalLiveLayoutInsertions } from '../reconciliation/terminal-live-layout-reconciliation'
import { withoutLayoutPersist } from '../persistence/without-layout-persist'
import type { TerminalTabCloseIntent } from '../../../terminal/tab-lifecycle/terminal-tab-close-intent'

function applyPlannedInsertions(manager: PaneManager, layout: TerminalLayoutSnapshot): void {
  if (!layout.root) {
    return
  }
  const mountedLeafIds = manager.getPanes().map((pane) => pane.leafId)
  for (const insertion of planTerminalLiveLayoutInsertions(layout.root, mountedLeafIds)) {
    const sourcePaneId = manager.getNumericIdForLeaf(insertion.sourceLeafId)
    if (sourcePaneId === null || manager.getNumericIdForLeaf(insertion.newLeafId) !== null) {
      continue
    }
    const ratio =
      insertion.ratio === undefined
        ? undefined
        : insertion.placement === 'before'
          ? 1 - insertion.ratio
          : insertion.ratio
    const ptyId = layout.ptyIdsByLeafId?.[insertion.newLeafId]
    manager.splitPaneAroundLeafIds(insertion.sourceLeafIds, sourcePaneId, insertion.direction, {
      leafId: insertion.newLeafId,
      placement: insertion.placement,
      ...(ratio !== undefined && { ratio }),
      ...(ptyId ? { ptyId } : {}),
      activate: false
    })
  }
}

function materializeStoredSiblings(
  manager: PaneManager,
  paneId: number,
  closingLeafId: string,
  layout: TerminalLayoutSnapshot,
  storeLeafIds: readonly string[],
  suppressLayoutPersistRef?: { current: boolean }
): void {
  const mount = (): void => {
    applyPlannedInsertions(manager, layout)
    if (manager.getPanes().length > 1) {
      return
    }
    const siblingLeafId =
      storeLeafIds.find((id) => id !== closingLeafId && layout.ptyIdsByLeafId?.[id]) ??
      storeLeafIds.find((id) => id !== closingLeafId)
    if (!siblingLeafId) {
      return
    }
    const ptyId = layout.ptyIdsByLeafId?.[siblingLeafId]
    if (
      manager.splitPane(paneId, 'vertical', {
        leafId: siblingLeafId,
        ...(ptyId ? { ptyId } : {}),
        activate: false
      })
    ) {
      applyPlannedInsertions(manager, layout)
    }
  }
  if (suppressLayoutPersistRef) {
    withoutLayoutPersist(suppressLayoutPersistRef, mount)
  } else {
    mount()
  }
}

export function useTerminalPaneCloseActions({
  tabSurface,
  paneHost,
  dialogs,
  errors,
  storeActions,
  bannerActions,
  ptyBindings,
  persistence
}: Pick<
  TerminalPaneGroups,
  | 'tabSurface'
  | 'paneHost'
  | 'dialogs'
  | 'errors'
  | 'storeActions'
  | 'bannerActions'
  | 'ptyBindings'
> & {
  persistence?: Pick<TerminalPaneGroups['persistence'], 'suppressLayoutPersistRef'>
}) {
  const confirmedCloseRef = useRef<(() => void) | null>(null)
  const { onCloseTab, tabId, worktreeId } = tabSurface
  const { managerRef, paneTransportsRef } = paneHost
  const { pendingCloseConfirmation, setPendingCloseConfirmation } = dialogs
  const { setTerminalErrorsByPaneId } = errors
  const { updateSettings } = storeActions
  const { clearSessionRestoredBannerForPane } = bannerActions
  const { syncPanePtyLayoutBinding, syncPanePtyLayoutBindingForLeaf } = ptyBindings
  // The window's half of a split pane's close: its transport, status and pane go.
  const closePaneLocally = useCallback(
    (paneId: number, committedLeafId: string | undefined, reason: TerminalTabCloseIntent) => {
      const manager = managerRef.current
      // Why the pane check: main's answer can land after the pane already went.
      if (!manager || (committedLeafId && manager.getLeafId(paneId) !== committedLeafId)) {
        return
      }
      // A sibling went while main answered: this pane is now the tab's last, so its close closes the tab.
      if (committedLeafId && manager.getPanes().length <= 1) {
        onCloseTab(reason)
        return
      }
      const ptyId = paneTransportsRef.current.get(paneId)?.getPtyId() ?? null
      closeWebRuntimeTerminal(ptyId, worktreeId)
      clearSessionRestoredBannerForPane(paneId)
      const leafId = manager.getLeafId(paneId)
      if (leafId) {
        const launchPane = useAppStore
          .getState()
          .tabsByWorktree[worktreeId]?.find((tab) => tab.id === tabId)?.agentLaunchPane
        if (reason === 'user' && launchPane?.leafId === leafId && !launchPane.outcome) {
          // The user closed a launch pane whose agent is still starting; main stops that launch.
          noteAgentLaunchPaneClosedByUser(tabId, leafId)
        }
        if (!committedLeafId) {
          commitTerminalSurfaceClose(worktreeId, { kind: 'pane', tabId, leafId })
        }
        retireUnboundIpcTerminalPane({
          getState: useAppStore.getState,
          tabId,
          leafId,
          transport: paneTransportsRef.current.get(paneId),
          getTransports: () => paneTransportsRef.current
        })
        useAppStore.getState().setCacheTimerStartedAt(makePaneKey(tabId, leafId), null)
        useAppStore.getState().dropAgentStatus(makePaneKey(tabId, leafId), { paneRemoved: true })
      }
      setTerminalErrorsByPaneId((current) => clearPaneTerminalError(current, paneId))
      if (leafId) {
        retireUnboundRuntimeTerminalPane({
          getState: useAppStore.getState,
          tabId,
          leafId,
          transport: paneTransportsRef.current.get(paneId),
          getTransports: () => paneTransportsRef.current
        })
        syncPanePtyLayoutBindingForLeaf?.(leafId, null, paneId)
      } else {
        syncPanePtyLayoutBinding(paneId, null)
      }
      manager.closePane(paneId, { closedByUser: reason === 'user' })
    },
    [
      clearSessionRestoredBannerForPane,
      onCloseTab,
      syncPanePtyLayoutBinding,
      syncPanePtyLayoutBindingForLeaf,
      tabId,
      worktreeId,
      managerRef,
      paneTransportsRef,
      setTerminalErrorsByPaneId
    ]
  )
  const executeClosePane = useCallback(
    (paneId: number, reason: TerminalTabCloseIntent) => {
      const manager = managerRef.current
      if (!manager) {
        return
      }
      if (manager.getPanes().length <= 1) {
        onCloseTab(reason)
        return
      }
      const leafId = manager.getLeafId(paneId)
      const transport = paneTransportsRef.current.get(paneId)
      const retireNotice = leafId
        ? captureTerminalPaneNoticeRetirement({
            tabId,
            worktreeId,
            leafId,
            transport,
            ptyId:
              transport?.getPtyId() ??
              useAppStore.getState().terminalLayoutsByTabId[tabId]?.ptyIdsByLeafId?.[leafId],
            getTransports: () => paneTransportsRef.current
          })
        : undefined
      // Main closes the pane first; the window removes it when main's frame does.
      if (
        leafId &&
        sendUserPaneCloseToLayoutOwner(
          { worktreeId, tabId, leafId, paneId },
          {
            onAcceptedClose: retireNotice,
            getManager: () => managerRef.current,
            closeTab: () => onCloseTab(reason),
            closePaneLocally: (id, committedLeafId) => closePaneLocally(id, committedLeafId, reason)
          }
        )
      ) {
        return
      }
      closePaneLocally(paneId, undefined, reason)
    },
    [closePaneLocally, onCloseTab, tabId, worktreeId, managerRef, paneTransportsRef]
  )
  const getCloseDialogCopyKind = useCallback(
    (paneId: number) => resolveLeafCloseCopyKind(tabId, managerRef.current?.getLeafId(paneId)),
    [tabId, managerRef]
  )
  const handleRequestClosePane = useCallback(
    (paneId: number) => {
      if ((managerRef.current?.getPanes().length ?? 0) <= 1) {
        executeClosePane(paneId, 'user')
        return
      }
      const transport = paneTransportsRef.current.get(paneId)
      const pending = capturePendingTerminalPaneClose(
        { tabSurface, paneHost },
        paneId,
        useAppStore.getState
      )
      const ptyId = transport?.getPtyId() ?? pending?.ptyId
      if (!ptyId) {
        executeClosePane(paneId, 'user')
        return
      }
      const settings = useAppStore.getState().settings
      const close = (): void => {
        if (!pending || pending.isCurrent()) {
          executeClosePane(paneId, 'user')
        }
      }
      let decided = false
      const decide = (act: () => void): void => {
        if (decided) {
          return
        }
        decided = true
        act()
      }
      const confirmClose = (): void => {
        if (pending && !pending.isCurrent()) {
          return
        }
        confirmedCloseRef.current = close
        setPendingCloseConfirmation({
          paneId,
          copyKind: getCloseDialogCopyKind(paneId)
        })
      }
      const probeTimeout = setTimeout(
        () =>
          decide(
            pending && settings?.skipCloseTerminalWithRunningProcessConfirm ? close : confirmClose
          ),
        RUNNING_CLOSE_PROBE_TIMEOUT_MS
      )
      // Reuse tab-close admission so unanswered-host behavior cannot drift between split and tab closes.
      void probePtyRunningWork([ptyId], {
        timeoutMs: RUNNING_CLOSE_PROBE_TIMEOUT_MS,
        leaveStoppedHost: true
      })
        .then((probes) => {
          clearTimeout(probeTimeout)
          decide(() => {
            if (
              probes[0]?.verdict === 'exited' ||
              settings?.skipCloseTerminalWithRunningProcessConfirm
            ) {
              close()
            } else {
              confirmClose()
            }
          })
        })
        .catch(() => {
          clearTimeout(probeTimeout)
          decide(
            pending && !settings?.skipCloseTerminalWithRunningProcessConfirm ? confirmClose : close
          )
        })
    },
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- Preserve the pre-split dependency contract.
    [executeClosePane, getCloseDialogCopyKind]
  )

  const closeActivePane = useCallback((): void => {
    const manager = managerRef.current
    const pane = manager?.getActivePane() ?? manager?.getPanes()[0]
    if (pane) {
      handleRequestClosePane(pane.id)
    }
  }, [handleRequestClosePane, managerRef])
  useEffect(
    () => onActiveTerminalPaneCloseRequest(tabId, closeActivePane),
    [closeActivePane, tabId]
  )
  const closeLeafById = useCallback(
    (leafId: string): boolean => {
      const manager = managerRef.current
      const paneId = manager?.getNumericIdForLeaf(leafId) ?? null
      if (!manager || paneId === null) {
        return false
      }
      if (manager.getPanes().length <= 1) {
        const layout = useAppStore.getState().terminalLayoutsByTabId[tabId]
        const storeLeafIds = [
          ...(layout?.root ? collectLayoutLeafIdsInOrder(layout.root) : []),
          ...Object.keys(layout?.ptyIdsByLeafId ?? {})
        ]
        if (layout && storeLeafIds.some((id) => id !== leafId)) {
          // Materialize stored siblings before closing so the last mounted leaf is neither force-closed nor orphaned.
          materializeStoredSiblings(
            manager,
            paneId,
            leafId,
            layout,
            storeLeafIds,
            persistence?.suppressLayoutPersistRef
          )
          if (manager.getPanes().length <= 1) {
            return false
          }
          executeClosePane(paneId, 'user')
          return true
        }
        closeTerminalTab(tabId, {
          reason: 'user',
          force: true,
          skipRunningProcessConfirm: true
        })
        return true
      }
      executeClosePane(paneId, 'user')
      return true
    },
    [executeClosePane, managerRef, persistence?.suppressLayoutPersistRef, tabId]
  )
  useEffect(() => registerMountedTerminalLeafCloser(tabId, closeLeafById), [closeLeafById, tabId])
  const { handleSearchSelectedText } = useTerminalSelectionSearch()
  const handleConfirmClose = useCallback(
    (dontAskAgain: boolean) => {
      if (pendingCloseConfirmation === null || confirmedCloseRef.current === null) {
        return
      }
      const confirmedClose = confirmedCloseRef.current
      confirmedCloseRef.current = null
      setPendingCloseConfirmation(null)
      if (dontAskAgain) {
        void updateSettings({
          skipCloseTerminalWithRunningProcessConfirm: true
        })
      }
      confirmedClose()
    },
    [pendingCloseConfirmation, updateSettings, setPendingCloseConfirmation]
  )
  const handleCancelClose = useCallback(() => {
    confirmedCloseRef.current = null
    setPendingCloseConfirmation(null)
  }, [setPendingCloseConfirmation])

  return {
    closePaneLocally,
    executeClosePane,
    handleRequestClosePane,
    handleSearchSelectedText,
    handleConfirmClose,
    handleCancelClose
  }
}
