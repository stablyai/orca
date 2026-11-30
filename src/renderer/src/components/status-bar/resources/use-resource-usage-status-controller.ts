import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useAppStore } from '../../../store/index'
import { useDaemonActions } from '../../shared/useDaemonActions'
import type { UnifiedSessionRow } from './workspace-attribution/resource-usage-merge-types'
import type { ResourceSessionBindingInputs } from './workspace-attribution/resource-session-bindings'
import type { SortOption } from './popover/resource-usage-resource-tree'
import { folderWorkspaceToWorktree } from '../../../../../shared/folder-workspaces/folder-workspace-worktree'
import * as openSlices from './resource-usage-open-slices'
import {
  resolveResourceUsageSpaceScanReady,
  type ResourceUsageSpaceScanSnapshot
} from './resource-usage-space-scan-ready'
import { useResourceSessionInventory } from './inventory/use-resource-session-inventory'
import { useResourceUsageActions } from './session-actions/use-resource-usage-actions'
import { useResourceUsageDerivedModel } from './use-resource-usage-derived-model'
import { useRuntimeHostResources } from '../host-connections/use-runtime-host-resources'
import {
  collectRuntimeResourceEnvironmentIds,
  getRuntimeHostResourceNotices,
  toRuntimeHostResourceSamples
} from '../host-connections/runtime-host-resources'
import { getRepoExecutionHostId } from '../../../../../shared/execution-host/execution-host'

import { useResourceViewVisible } from './use-resource-view-visible'
import { useResourcePtyActions } from './pty/use-resource-pty-actions'
import { createPtyTabBindingSelector, withPtyTabBindings } from './pty/resource-pty-tab-bindings'
import { useResourceMemorySnapshot } from './use-resource-memory-snapshot'
import { useStatusBarOrcaMemory } from './use-status-bar-orca-memory'
import { acceptMemorySnapshot } from './accept-memory-snapshot'
import { orcaOwnerMemory } from './popover/resource-owner-split'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { isStatusBarMemoryShown } from '../../../../../shared/diagnostics/status-bar-memory-settings'
import { trackResourceManagerOpen } from './resource-manager-open-request'
import { useTranslate } from '@/i18n/use-translate'

let lastSelectedResourceTab: 'resources' | 'ptys' = 'resources'

const POLL_MS = 2_000

export function useResourceUsageStatusController() {
  const t = useTranslate()
  const snapshot = useAppStore((s) => s.memorySnapshot)
  const memorySnapshotError = useAppStore((s) => s.memorySnapshotError)
  const workspaceSessionReady = useAppStore((s) => s.workspaceSessionReady)
  const setActiveView = useAppStore((s) => s.setActiveView)
  const openModal = useAppStore((s) => s.openModal)
  const openSpacePage = useAppStore((s) => s.openSpacePage)
  const recordFeatureInteraction = useAppStore((s) => s.recordFeatureInteraction)
  const activeView = useAppStore((s) => s.activeView)
  const activeWorktreeId = useAppStore((s) => s.activeWorktreeId)
  const workspaceSpaceScannedAt = useAppStore((s) => s.workspaceSpaceAnalysis?.scannedAt ?? null)
  const workspaceSpaceScanning = useAppStore((s) => s.workspaceSpaceScanning)

  const [open, setOpen] = useState(false)
  const [selectedTab, setSelectedTabState] = useState(lastSelectedResourceTab)
  useEffect(() => (open ? trackResourceManagerOpen() : undefined), [open])
  const setSelectedTab = (tab: string): void => {
    if (tab !== 'resources' && tab !== 'ptys') {
      return
    }
    lastSelectedResourceTab = tab
    setSelectedTabState(tab)
  }
  const windowVisible = useResourceViewVisible()
  const resourceViewActive = windowVisible && open && selectedTab === 'resources'
  const ptyViewActive = windowVisible && open && selectedTab === 'ptys'
  const viewActive = resourceViewActive || ptyViewActive
  const fetchSnapshot = useResourceMemorySnapshot(resourceViewActive)
  const showStatusBarMemory = useAppStore(
    (s) => s.settings != null && isStatusBarMemoryShown(s.settings)
  )
  // Why: the badge renders the snapshot the Orca row renders, open or closed, so they cannot differ.
  // The web client has no local Orca processes, so it never asks.
  const orcaMemoryShown = showStatusBarMemory && !isWebClientLocation()
  const orcaMemory = useStatusBarOrcaMemory({
    enabled: orcaMemoryShown,
    sample: snapshot
      ? { bytes: orcaOwnerMemory(snapshot), collectedAt: snapshot.collectedAt }
      : null,
    onSnapshot: acceptMemorySnapshot
  })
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
  } = useResourceSessionInventory(workspaceSessionReady, resourceViewActive)
  const sessions = sessionInventory.sessions
  const [killConfirm, setKillConfirm] = useState<UnifiedSessionRow | null>(null)
  const [killing, setKilling] = useState(false)
  const [spaceScanSnapshot, setSpaceScanSnapshot] = useState<ResourceUsageSpaceScanSnapshot>(
    () => ({
      ready: false,
      previousScanning: workspaceSpaceScanning,
      lastSeenScannedAt: workspaceSpaceScannedAt
    })
  )
  // Why: tab titles churn on every keystroke; only the PTYs tab reads the whole map. Resource rows watch their own title.
  const runtimePaneTitlesByTabId = useAppStore((s) =>
    openSlices.getResourceUsageRuntimePaneTitlesByTabId(s, ptyViewActive)
  )
  // Why: the PTYs tab orders workspaces by Recent, which live stamps hold until the record catches up.
  const worktreeActivityStamps = useAppStore((s) =>
    openSlices.getResourceUsageWorktreeActivityStamps(s, ptyViewActive)
  )
  const folderActivityStamps = useAppStore((s) =>
    openSlices.getResourceUsageFolderActivityStamps(s, ptyViewActive)
  )
  const ptyActivityStamps = useMemo(
    () => ({ worktreeActivityStamps, folderActivityStamps }),
    [worktreeActivityStamps, folderActivityStamps]
  )
  const repos = useAppStore((s) => openSlices.getResourceUsageRepos(s, viewActive))
  const gitWorktrees = useAppStore((s) => openSlices.getResourceUsageAllWorktrees(s, viewActive))
  const folders = useAppStore((s) => openSlices.getResourceUsageFolderWorkspaces(s, viewActive))
  const projectGroups = useAppStore((s) => openSlices.getResourceUsageProjectGroups(s, viewActive))
  const allWorktrees = useMemo(
    () => [...gitWorktrees, ...folders.map(folderWorkspaceToWorktree)],
    [gitWorktrees, folders]
  )
  const tabsByWorktree = useAppStore((s) =>
    openSlices.getResourceUsageTabsByWorktree(s, viewActive)
  )
  const [selectPtyTabBindings] = useState(createPtyTabBindingSelector)
  const ptyTabsByWorktree = useAppStore((s) =>
    selectPtyTabBindings(openSlices.getResourceUsageTabsByWorktree(s, ptyViewActive))
  )
  const browserTabsByWorktree = useAppStore((s) =>
    openSlices.getResourceUsageBrowserTabsByWorktree(s, viewActive)
  )
  // Why: full binding maps stay behind open sentinels so unchanged counts don't rerender the closed segment.
  const ptyIdsByTabId = useAppStore((s) => openSlices.getResourceUsagePtyIdsByTabId(s, viewActive))
  const terminalLayoutsByTabId = useAppStore((s) =>
    openSlices.getResourceUsageTerminalLayoutsByTabId(s, viewActive)
  )
  // Why: sessions awaiting SSH reattach are live on the remote host with no other binding.
  const deferredSshSessionIdsByTabId = useAppStore((s) =>
    openSlices.getResourceUsageDeferredSshSessionIdsByTabId(s, viewActive)
  )
  const resourceSnapshot = snapshot
  const runtimeEnvironments = useAppStore((s) => s.runtimeEnvironments)
  const runtimeEnvironmentIds = useMemo(
    () =>
      collectRuntimeResourceEnvironmentIds([
        ...repos.map(getRepoExecutionHostId),
        ...allWorktrees.map((worktree) => worktree.hostId)
      ]),
    [repos, allWorktrees]
  )
  const runtimeHostResults = useRuntimeHostResources(
    resourceViewActive,
    runtimeEnvironmentIds,
    POLL_MS
  )
  const { runtimeHostResources, runtimeHostNotices } = useMemo(() => {
    const hostLabel = (environmentId: string): string =>
      runtimeEnvironments.find((environment) => environment.id === environmentId)?.name ||
      environmentId
    return {
      runtimeHostResources: toRuntimeHostResourceSamples(runtimeHostResults, hostLabel),
      runtimeHostNotices: getRuntimeHostResourceNotices(runtimeHostResults, hostLabel, t)
    }
  }, [runtimeHostResults, runtimeEnvironments, t])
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
    open: resourceViewActive,
    resourceSnapshot,
    runtimeHostResources,
    sessions,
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
    spaceScanReady,
    orcaMemoryLabel: orcaMemory.label,
    orcaMemoryShown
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
    ptyViewActive,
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
    refreshResources: () => {
      void fetchSnapshot()
      void refreshSessions()
    },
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
    resourceSnapshot,
    runtimeHostNotices,
    spaceScanReady,
    recordFeatureInteraction,
    orcaMemoryLabel: orcaMemory.label,
    onTriggerLookedAt: orcaMemory.onLookedAt,
    ...derived,
    ...actions
  }
}
