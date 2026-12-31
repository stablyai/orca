import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useAppStoreKey, useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import { useLiveRuntimePaneTitlesRecord } from '@/store/keyed-subscriptions/use-keyed-store-hooks'
import { useDaemonActions } from '../../shared/useDaemonActions'
import type { UnifiedSessionRow } from './workspace-attribution/resource-usage-merge-types'
import type { ResourceSessionBindingInputs } from './workspace-attribution/resource-session-bindings'
import type { SortOption } from './popover/resource-usage-resource-tree'
import { folderWorkspaceToWorktree } from '#shared/folder-workspaces/folder-workspace-worktree'
import { useResourceUsageOpenSlices } from './resource-usage-open-slices'
import {
  resolveResourceUsageSpaceScanReady,
  type ResourceUsageSpaceScanSnapshot
} from './resource-usage-space-scan-ready'
import { useResourceSessionInventory } from './inventory/use-resource-session-inventory'
import { useResourceUsageActions } from './session-actions/use-resource-usage-actions'
import { useResourceUsageDerivedModel } from './use-resource-usage-derived-model'
import type { PtyListedSession } from '#shared/terminal/pty/lifecycle/pty-listed-session'
import { useResourceShownMachine } from './use-resource-shown-machine'

import { useResourceViewVisible } from './use-resource-view-visible'
import { useResourcePtyActions } from './pty/use-resource-pty-actions'
import { withPtyTabBindings } from './pty/resource-pty-tab-bindings'
import { useResourceMemorySnapshot } from './use-resource-memory-snapshot'
import { trackResourceManagerOpen } from './resource-manager-open-request'
import { appStoreActions } from '@/store/actions'

let lastSelectedResourceTab: 'resources' | 'ptys' | 'cleanup' | 'commands' = 'resources'
let lastMachineOpened = false

const NO_SESSIONS: readonly PtyListedSession[] = []

export function useResourceUsageStatusController() {
  const snapshot = useAppStoreKey('memorySnapshot')
  const memorySnapshotError = useAppStoreKey('memorySnapshotError')
  const workspaceSessionReady = useAppStoreKey('workspaceSessionReady')
  const { setActiveView, openModal } = appStoreActions
  const { openSpacePage, recordFeatureInteraction } = appStoreActions
  const activeView = useAppStoreKey('activeView')
  const workspaceSpaceScannedAt = useAppStoreKey(
    'workspaceSpaceAnalysis',
    (s) => s?.scannedAt ?? null
  )
  const workspaceSpaceScanning = useAppStoreKey('workspaceSpaceScanning')

  const [open, setOpen] = useState(false)
  const activeWorktreeId = useAppStoreKeyWhen(open, 'activeWorktreeId', (id) => id, null)
  const [selectedTab, setSelectedTabState] = useState(lastSelectedResourceTab)
  useEffect(() => (open ? trackResourceManagerOpen() : undefined), [open])
  const setSelectedTab = (tab: string): void => {
    if (tab === 'resources' || tab === 'ptys' || tab === 'cleanup' || tab === 'commands') {
      lastSelectedResourceTab = tab
      setSelectedTabState(tab)
    }
  }
  const [machineOpened, setMachineOpenedState] = useState(lastMachineOpened)
  const setMachineOpened = (opened: boolean): void => {
    lastMachineOpened = opened
    setMachineOpenedState(opened)
  }
  const windowVisible = useResourceViewVisible()
  const tabActive = windowVisible && open
  const resourceViewActive = tabActive && selectedTab === 'resources'
  const shown = useResourceShownMachine(tabActive, resourceViewActive, machineOpened)
  const { serverEnvironmentId, machineViewActive } = shown
  const ptyViewActive = tabActive && selectedTab === 'ptys' && !serverEnvironmentId
  const cleanupViewActive = tabActive && selectedTab === 'cleanup' && !serverEnvironmentId
  const viewActive = machineViewActive || ptyViewActive
  const localResourcesActive = machineViewActive && !serverEnvironmentId
  const bindingsActive = resourceViewActive || ptyViewActive || cleanupViewActive
  const fetchSnapshot = useResourceMemorySnapshot(localResourcesActive)
  const localPtyInventory = useResourceSessionInventory(workspaceSessionReady, ptyViewActive, true)
  const ptyActions = useResourcePtyActions(localPtyInventory)
  const [sortOption, setSortOption] = useState<SortOption>('memory')
  const [collapsedRepos, setCollapsedRepos] = useState<Set<string>>(new Set())
  const [collapsedWorktrees, setCollapsedWorktrees] = useState<Set<string>>(new Set())
  const [appCollapsed, setAppCollapsed] = useState(true)
  const {
    sessionInventory,
    observedAt: resourcesObservedAt,
    sessionsError,
    rereading: sessionsRereading,
    refreshSessions,
    clearSessionsError,
    removeSession,
    removeSessions
  } = useResourceSessionInventory(
    workspaceSessionReady,
    // The machine list keeps the Cleanup tab's orphan count current too.
    (resourceViewActive && !serverEnvironmentId) || cleanupViewActive
  )
  const sessions = sessionInventory.sessions
  const [killConfirm, setKillConfirm] = useState<UnifiedSessionRow | null>(null)
  const [killing, setKilling] = useState(false)
  const [spaceScanSnapshot, setSpaceScanSnapshot] = useState<ResourceUsageSpaceScanSnapshot>({
    ready: false,
    previousScanning: workspaceSpaceScanning,
    lastSeenScannedAt: workspaceSpaceScannedAt
  })
  const {
    runtimePaneTitles,
    worktreeActivityStamps,
    folderActivityStamps,
    repos,
    gitWorktrees,
    folders,
    projectGroups,
    tabsByWorktree,
    browserTabsByWorktree,
    ptyIdsByTabId,
    terminalLayoutsByTabId,
    deferredSshSessionIdsByTabId,
    ptyTabsByWorktree
  } = useResourceUsageOpenSlices({
    viewActive,
    bindingsActive,
    ptyViewActive,
    localResourcesActive
  })
  const runtimePaneTitlesByTabId = useLiveRuntimePaneTitlesRecord(runtimePaneTitles, ptyViewActive)
  const ptyActivityStamps = useMemo(
    () => ({ worktreeActivityStamps, folderActivityStamps }),
    [worktreeActivityStamps, folderActivityStamps]
  )
  const allWorktrees = useMemo(
    () => [...gitWorktrees, ...folders.map(folderWorkspaceToWorktree)],
    [gitWorktrees, folders]
  )
  const shownSnapshot = serverEnvironmentId ? shown.serverSnapshot : snapshot
  // Why: ptyIdsByTabId tracks mounted/live panes only; Resource Manager reads restored wake hints only for classification.
  const resourceSessionBindings = useMemo<ResourceSessionBindingInputs>(
    () => ({
      ptyIdsByTabId,
      tabsByWorktree,
      terminalLayoutsByTabId,
      deferredSshSessionIdsByTabId,
      workspaceSessionReady
    }),
    [
      ptyIdsByTabId,
      tabsByWorktree,
      terminalLayoutsByTabId,
      deferredSshSessionIdsByTabId,
      workspaceSessionReady
    ]
  )
  const ptySessionBindings = useMemo(
    () =>
      withPtyTabBindings(ptyTabsByWorktree, {
        ptyIdsByTabId,
        terminalLayoutsByTabId,
        workspaceSessionReady
      }),
    [ptyTabsByWorktree, ptyIdsByTabId, terminalLayoutsByTabId, workspaceSessionReady]
  )

  // Why: after a kill unmounts the session, focus would fall to <body>; park a ref on the popover body to restore it stably for keyboard users.
  const popoverBodyRef = useRef<HTMLDivElement | null>(null)
  const popoverBodyFocusFrameRef = useRef<number | null>(null)
  const mountedRef = useMountedRef()

  const cancelPopoverBodyFocusFrame = useCallback((): void => {
    if (popoverBodyFocusFrameRef.current === null) {
      return
    }
    cancelAnimationFrame(popoverBodyFocusFrameRef.current)
    popoverBodyFocusFrameRef.current = null
  }, [])

  const setPopoverBodyNode = useCallback(
    (node: HTMLDivElement | null): void => {
      // Why: the queued post-kill focus is only valid while the popover body exists.
      if (!node) {
        cancelPopoverBodyFocusFrame()
      }
      popoverBodyRef.current = node
    },
    [cancelPopoverBodyFocusFrame]
  )

  const daemonActions = useDaemonActions({
    onRestartSettled: () => {
      clearSessionsError()
      void fetchSnapshot()
      void refreshSessions()
    }
  })

  // Why: Space scans can finish after the user closes the full page/popover; the status-bar trigger becomes the handoff point.
  const nextSpaceScanSnapshot = resolveResourceUsageSpaceScanReady({
    snapshot: spaceScanSnapshot,
    open,
    activeView,
    scannedAt: workspaceSpaceScannedAt,
    scanning: workspaceSpaceScanning
  })
  if (
    nextSpaceScanSnapshot.ready !== spaceScanSnapshot.ready ||
    nextSpaceScanSnapshot.previousScanning !== spaceScanSnapshot.previousScanning ||
    nextSpaceScanSnapshot.lastSeenScannedAt !== spaceScanSnapshot.lastSeenScannedAt
  ) {
    // Why: guarded render-time state update (no ref mutation during render); React can safely retry it before commit.
    setSpaceScanSnapshot(nextSpaceScanSnapshot)
  }
  const spaceScanReady = nextSpaceScanSnapshot.ready

  const derived = useResourceUsageDerivedModel({
    open: machineViewActive,
    orphansActive: tabActive,
    resourceSnapshot: shownSnapshot,
    serverHostId: shown.serverHostId,
    sessions: serverEnvironmentId ? NO_SESSIONS : sessions,
    resourceSessionBindings,
    repos,
    allWorktrees,
    projectGroups,
    browserTabsByWorktree,
    workspaceSessionReady,
    sessionCount: resourcesObservedAt === null ? null : sessionInventory.count,
    sessionsError,
    sessionsRereading,
    memorySnapshotError,
    snapshot,
    spaceScanReady
  })
  const actions = useResourceUsageActions({
    setCollapsedRepos,
    setCollapsedWorktrees,
    setOpen,
    setActiveView,
    openModal,
    openSpacePage,
    refreshSessions,
    removeSession,
    removeSessions,
    sessions,
    resourceSessionBindings,
    workspaceSessionReady,
    sessionsRereading,
    killConfirm,
    setKillConfirm,
    setKilling,
    mountedRef,
    cancelPopoverBodyFocusFrame,
    popoverBodyRef,
    popoverBodyFocusFrameRef
  })

  return {
    open,
    setOpen,
    selectedTab,
    setSelectedTab,
    setMachineOpened,
    ptyViewActive,
    commandViewActive: tabActive && selectedTab === 'commands',
    resourceViewActive,
    localPtyInventory,
    resourcesObservedAt,
    ptyActions,
    ptySessionBindings,
    resourceSessionBindings,
    runtimePaneTitlesByTabId,
    ptyActivityStamps,
    repos,
    projectGroups,
    allWorktrees,
    ...shown,
    machineListShown: selectedTab === 'resources' && shown.showsMachineList,
    refreshResources: () => {
      if (serverEnvironmentId) {
        shown.refreshServer()
        return
      }
      void fetchSnapshot()
      void refreshSessions()
    },
    refreshCleanupSessions: () => void refreshSessions(),
    sortOption,
    setSortOption,
    collapsedRepos,
    collapsedWorktrees,
    appCollapsed,
    setAppCollapsed,
    activeWorktreeId,
    killConfirm,
    setKillConfirm,
    killing,
    setPopoverBodyNode,
    daemonActions,
    resourceSnapshot: shownSnapshot,
    memoryUnavailable: !serverEnvironmentId && snapshot === null && memorySnapshotError !== null,
    spaceScanReady,
    recordFeatureInteraction,
    ...derived,
    ...actions
  }
}
