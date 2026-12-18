import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import {
  CLOSE_TERMINAL_PANE_EVENT,
  SET_TERMINAL_PANE_TITLE_EVENT,
  OPEN_SIDE_CHAT_EVENT,
  type OpenSideChatDetail,
  type CloseTerminalPaneDetail,
  type SetTerminalPaneTitleDetail
} from '@/constants/terminal'
import { resolveLeafIdForManager } from '@/lib/pane-manager/pane-key-resolution'
import { consumePendingWebRuntimeSplitMirrorTelemetry } from '@/runtime/hosted-terminals/actions/web-runtime-terminal-split'
import { scheduleRuntimeGraphSync } from '@/runtime/sync-runtime-graph/graph-sync-scheduler'
import { closeTerminalTab } from '../../terminal/tab-lifecycle/terminal-tab-actions'
import { useAppStore } from '@/store/index'
import { makePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import { splitPaneWithOneShotStartup } from '../layout/split/pane-split-startup'
import { recordCreatedTerminalPaneSplit } from '../layout/split/terminal-pane-split-completion'
import { applyTerminalPaneCloseRequest } from '../layout/close/terminal-pane-lifecycle-close'
import {
  registerTerminalPaneSplitRequestHandler,
  resolveTerminalPaneSplitSourceId
} from '../layout/split/terminal-pane-split-request-routing'
import type { PtyConnectionDeps } from '../pty-connection/pty-connection-deps'
import type { DetachTerminalPaneToNewTab } from '../layout/detach/terminal-pane-tab-detach'
import {
  registerTerminalPaneMoveToNewTabHandler,
  resolvePaneMoveTargetGroup
} from '../layout/detach/terminal-pane-move-request-routing'
import { createTabWindowEventRouter } from './terminal-tab-window-event-router'
import { openSideChatInTab, takePendingSideChatInTab } from '../side-chat/side-chat-tab-open'

const registerSetPaneTitleHandler = createTabWindowEventRouter<SetTerminalPaneTitleDetail>(
  SET_TERMINAL_PANE_TITLE_EVENT
)
const registerClosePaneHandler =
  createTabWindowEventRouter<CloseTerminalPaneDetail>(CLOSE_TERMINAL_PANE_EVENT)
const registerOpenSideChatHandler =
  createTabWindowEventRouter<OpenSideChatDetail>(OPEN_SIDE_CHAT_EVENT)

export function installTerminalPaneMountEvents(args: {
  manager: PaneManager
  deps: {
    tabId: string
    worktreeId: string
    isActive: boolean
    managerRef: React.RefObject<PaneManager | null>
    showPaneTitle: (paneId: number, title: string | null) => void
    persistLayoutSnapshot: () => void
    syncCanExpandState: () => void
    queueResizeAll: (focusActive: boolean) => void
    detachPaneToNewTab?: DetachTerminalPaneToNewTab
  }
  ptyDeps: PtyConnectionDeps
}): () => void {
  const { deps, ptyDeps } = args
  const { detachPaneToNewTab } = deps
  const unregisterPaneMoveHandler = detachPaneToNewTab
    ? registerTerminalPaneMoveToNewTabHandler(deps.worktreeId, deps.tabId, async (move) => {
        const sourcePaneId = deps.managerRef.current?.getNumericIdForLeaf(move.leafId) ?? null
        const group = resolvePaneMoveTargetGroup(
          useAppStore.getState(),
          deps.worktreeId,
          deps.tabId,
          move
        )
        if (sourcePaneId === null || !group) {
          return null
        }
        return detachPaneToNewTab(sourcePaneId, { ...group, targetTabId: move.targetTabId })
      })
    : () => {}
  const unregisterTerminalPaneSplitRequestHandler = registerTerminalPaneSplitRequestHandler(
    deps.tabId,
    deps.worktreeId,
    (detail) => {
      const mgr = deps.managerRef.current
      if (!mgr) {
        return
      }
      if (detail.newLeafId && mgr.getNumericIdForLeaf(detail.newLeafId) !== null) {
        return
      }
      const sourcePaneId = resolveTerminalPaneSplitSourceId(detail, (leafId) =>
        mgr.getNumericIdForLeaf(leafId)
      )
      if (sourcePaneId < 0) {
        return
      }
      const splitOptions = {
        ...(detail.newLeafId ? { leafId: detail.newLeafId } : {}),
        ...(detail.ptyId ? { ptyId: detail.ptyId } : {}),
        ...(detail.activate === false ? { activate: false } : {})
      }
      const split = () => mgr.splitPane(sourcePaneId, detail.direction, splitOptions)
      const createdPane =
        detail.command || detail.env
          ? splitPaneWithOneShotStartup(
              ptyDeps,
              { command: detail.command, env: detail.env },
              split
            )
          : split()
      const telemetrySuppressed =
        !detail.command && createdPane
          ? consumePendingWebRuntimeSplitMirrorTelemetry(detail.sourcePtyId, detail.direction)
          : false
      recordCreatedTerminalPaneSplit(createdPane, {
        source: detail.telemetrySource ?? 'command',
        direction: detail.direction,
        telemetrySuppressed
      })
    }
  )

  const unregisterClosePaneHandler = registerClosePaneHandler(deps.tabId, (detail) => {
    const mgr = deps.managerRef.current
    if (!mgr) {
      return
    }
    const result = applyTerminalPaneCloseRequest({
      detail,
      manager: mgr,
      getPtyIdForLeaf: (leafId) =>
        useAppStore.getState().terminalLayoutsByTabId[deps.tabId]?.ptyIdsByLeafId?.[leafId],
      closeTab: (reason) =>
        closeTerminalTab(deps.tabId, { reason, skipRunningProcessConfirm: true }),
      closeTabPreservingPty: () => {
        const store = useAppStore.getState()
        if (detail.retireSurface && detail.leafId) {
          store.retireAgentPaneAuthority(makePaneKey(deps.tabId, detail.leafId), {
            preserveSleepingAgentSession: true
          })
        }
        store.closeTab(deps.tabId, {
          reason: 'pty-exit',
          captureRecentlyClosed: false
        })
      }
    })
    if (result !== 'pane') {
      return
    }
    scheduleRuntimeGraphSync()
    deps.syncCanExpandState()
    deps.queueResizeAll(deps.isActive)
    deps.persistLayoutSnapshot()
  })

  const unregisterSetPaneTitleHandler = registerSetPaneTitleHandler(deps.tabId, (detail) => {
    const resolution = resolveLeafIdForManager(deps.tabId, detail.leafId, deps.managerRef.current)
    if (resolution.status === 'resolved') {
      deps.showPaneTitle(resolution.numericPaneId, detail.title)
    }
  })

  const openSideChat = (): void => {
    const manager = deps.managerRef.current
    if (manager) {
      openSideChatInTab({ manager, tabId: deps.tabId, worktreeId: deps.worktreeId })
    }
  }
  const unregisterOpenSideChatHandler = registerOpenSideChatHandler(deps.tabId, openSideChat)
  // A parked tab's menu asked before this mount; its panes connect after this install.
  const pendingSideChatTimer = takePendingSideChatInTab(deps.tabId)
    ? setTimeout(openSideChat, 0)
    : null

  return () => {
    unregisterSetPaneTitleHandler()
    unregisterOpenSideChatHandler()
    if (pendingSideChatTimer !== null) {
      clearTimeout(pendingSideChatTimer)
    }
    unregisterPaneMoveHandler()
    unregisterTerminalPaneSplitRequestHandler()
    unregisterClosePaneHandler()
  }
}
