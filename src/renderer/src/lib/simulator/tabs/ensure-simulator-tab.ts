import { useAppStore } from '@/store/index'
import { findLonePaneSourceGroupId } from '@/store/slices/tabs/lone-pane-split-source'
import { findReusableRightSplitGroupId } from './emulator-right-split-target'
import { cancelPendingSimulatorPaneShutdown } from './simulator-pane-shutdown-scheduler'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import {
  findAmbiguousWorktreeIds,
  getActiveExecutionHostIdForWorktree,
  isUnifiedTabOwnedByWorktree
} from '../../workspace/ownership/unified-tab-host-ownership'
import { isExecutionHostAliasForWorktree } from '../../workspace/ownership/worktree-execution-host-alias'
import { folderWorkspaceToWorktree } from '../../../../../shared/folder-workspaces/folder-workspace-worktree'
import {
  noteSimulatorTabCreatedHere,
  openingSimulatorTabId,
  openSimulatorTabThroughLayoutOwner
} from './simulator-tab-layout-owner'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { frameDrawnServerEnvironmentId } from '@/runtime/workspace-layout/frames/paired-server-workspace'
import { mirroredRuntimeEnvironmentIdForWorkspace } from '@/runtime/web-session-tabs-sync/workspace-selection/mirrored-workspace-owner'
import { canHoldDesktopCreatedServerTab } from '@/store/workspace-layout/frames/frame-drawn-chat-tab-placement'
import { afterPendingTab } from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import { SIMULATOR_DEFAULT_TAB_LABEL } from './simulator-tab-label'

type EnsureSimulatorTabOptions = {
  targetGroupId?: string
  placement?: 'activeGroup' | 'rightSplit'
  /** Always a new split on this side, shown there without taking focus. */
  split?: 'right' | 'down'
  surfacePane?: boolean
  executionHostId?: ExecutionHostId
}

type ExistingSimulatorTab = {
  id: string
  groupId: string
  contentType: string
}

function getSimulatorWorktrees(state: ReturnType<typeof useAppStore.getState>, worktreeId: string) {
  return [
    ...(state.allWorktrees?.() ?? []),
    ...(selectFolderWorkspaces(state) ?? []).map(folderWorkspaceToWorktree)
  ].filter((worktree) => worktree.id === worktreeId)
}

function resolveSimulatorExecutionHostId(
  state: ReturnType<typeof useAppStore.getState>,
  worktreeId: string,
  requestedHostId?: ExecutionHostId
): ExecutionHostId | undefined {
  const worktrees = getSimulatorWorktrees(state, worktreeId)
  const preferredHostId = requestedHostId ?? getActiveExecutionHostIdForWorktree(state, worktreeId)
  if (
    preferredHostId &&
    worktrees.some((worktree) => isExecutionHostAliasForWorktree(preferredHostId, worktree))
  ) {
    return preferredHostId
  }
  if (requestedHostId) {
    return requestedHostId
  }
  return worktrees.length === 1 ? (worktrees[0].hostId ?? LOCAL_EXECUTION_HOST_ID) : requestedHostId
}

export function getSimulatorTabForWorktree(
  worktreeId: string,
  executionHostId?: ExecutionHostId
): ExistingSimulatorTab | null {
  const state = useAppStore.getState()
  const worktrees = getSimulatorWorktrees(state, worktreeId)
  const activeExecutionHostId =
    executionHostId ?? getActiveExecutionHostIdForWorktree(state, worktreeId)
  const activeWorktree = worktrees.find((worktree) =>
    activeExecutionHostId ? isExecutionHostAliasForWorktree(activeExecutionHostId, worktree) : false
  )
  const simulatorTabs = (state.unifiedTabsByWorktree[worktreeId] ?? []).filter(
    (tab) => tab.contentType === 'simulator'
  )
  if (worktrees.length === 0) {
    if (executionHostId) {
      return simulatorTabs.find((tab) => tab.executionHostId === executionHostId) ?? null
    }
    return simulatorTabs[0] ?? null
  }
  if (executionHostId && !activeWorktree) {
    return simulatorTabs.find((tab) => tab.executionHostId === executionHostId) ?? null
  }
  const target = activeWorktree ?? (worktrees.length === 1 ? worktrees[0] : null)
  if (!target) {
    return null
  }
  const ambiguousWorktreeIds = findAmbiguousWorktreeIds(worktrees)
  return (
    simulatorTabs.find((tab) => isUnifiedTabOwnedByWorktree(tab, target, ambiguousWorktreeIds)) ??
    null
  )
}

export function ensureSimulatorTab(
  worktreeId: string,
  options?: EnsureSimulatorTabOptions
): string | null {
  const store = useAppStore.getState()
  if (store.settings?.mobileEmulatorEnabled === false) {
    return null
  }
  const sourceGroupId =
    options?.targetGroupId ??
    store.activeGroupIdByWorktree[worktreeId] ??
    store.groupsByWorktree[worktreeId]?.[0]?.id ??
    // Main's frames draw no empty group: open into the workspace's root one.
    store.ensureWorktreeRootGroup(worktreeId)
  if (!sourceGroupId) {
    return null
  }
  cancelPendingSimulatorPaneShutdown(worktreeId)

  const executionHostId = resolveSimulatorExecutionHostId(
    store,
    worktreeId,
    options?.executionHostId
  )
  const existing = getSimulatorTabForWorktree(worktreeId, executionHostId)
  const shouldSurface = options?.surfacePane ?? true
  if (existing) {
    if (shouldSurface && store.activeWorktreeId === worktreeId) {
      store.activateTab(existing.id)
      store.focusGroup(worktreeId, existing.groupId)
      store.setActiveTabType('simulator', worktreeId)
    }
    return existing.id
  }

  const label = SIMULATOR_DEFAULT_TAB_LABEL
  const reusableRightGroupId =
    options?.placement === 'rightSplit' && shouldSurface
      ? findReusableRightSplitGroupId(store.layoutByWorktree[worktreeId], sourceGroupId)
      : null
  // Paired-server frame groups belong to another host; use the group beside which this desktop would split.
  const serverEnvironmentId = frameDrawnServerEnvironmentId(store, worktreeId)
  const splitDirection = serverEnvironmentId
    ? undefined
    : (options?.split ??
      (options?.placement === 'rightSplit' &&
      shouldSurface &&
      !reusableRightGroupId &&
      // Why: with the area already split, rightSplit reuses or falls through — it never makes a third pane.
      findLonePaneSourceGroupId(store, worktreeId, sourceGroupId) !== null
        ? 'right'
        : undefined))
  const groupId = reusableRightGroupId ?? sourceGroupId
  const drawHere = (tabId?: string): string | null => {
    // Create directly in the split group; create-then-move can persist an intermediate state during HMR.
    const splitTab = splitDirection
      ? store.createUnifiedTabInSplit(
          worktreeId,
          'simulator',
          { sourceGroupId, splitDirection },
          {
            ...(tabId ? { id: tabId } : {}),
            label,
            activate: shouldSurface,
            ...hostOf(executionHostId)
          }
        )
      : null
    if (splitTab) {
      return splitTab.id
    }
    const id = tabId ?? createBrowserUuid()
    store.createUnifiedTab(worktreeId, 'simulator', {
      id,
      label,
      targetGroupId: groupId,
      activate: reusableRightGroupId ? true : shouldSurface,
      ...(reusableRightGroupId ? { placementFixed: true } : {}),
      ...hostOf(executionHostId)
    })
    if (reusableRightGroupId || shouldSurface) {
      surfaceCreatedSimulatorTab(worktreeId, id)
    }
    return id
  }

  const opening = openingSimulatorTabId(worktreeId)
  if (opening) {
    if (shouldSurface) {
      // `attach --focus` asks for the tab before main has drawn it.
      afterPendingTab(opening, (shownId) => {
        if (shownId && useAppStore.getState().activeWorktreeId === worktreeId) {
          surfaceCreatedSimulatorTab(worktreeId, shownId)
        }
      })
    }
    return opening
  }
  const sent = openSimulatorTabThroughLayoutOwner(store, {
    worktreeId,
    label,
    groupId,
    ...(splitDirection ? { splitDirection } : {}),
    surface: (tabId) => {
      if (shouldSurface) {
        surfaceCreatedSimulatorTab(worktreeId, tabId)
      }
    },
    drawHere
  })
  if (sent) {
    return sent
  }

  const drawnId = drawHere()
  const holdEnvironmentId =
    serverEnvironmentId ?? mirroredRuntimeEnvironmentIdForWorkspace(store, worktreeId)
  if (
    drawnId &&
    holdEnvironmentId &&
    canHoldDesktopCreatedServerTab(holdEnvironmentId, worktreeId)
  ) {
    noteSimulatorTabCreatedHere(holdEnvironmentId, worktreeId, drawnId)
  }
  return drawnId
}

function hostOf(executionHostId: ExecutionHostId | undefined): {
  executionHostId?: ExecutionHostId
} {
  return executionHostId ? { executionHostId } : {}
}

function surfaceCreatedSimulatorTab(worktreeId: string, tabId: string): void {
  const store = useAppStore.getState()
  store.activateTab(tabId)
  store.setActiveTabType('simulator', worktreeId)
  // Why read by id: placement falls back to the active group when the requested one is gone.
  const groupId = store.getTab(tabId)?.groupId
  if (groupId) {
    store.focusGroup(worktreeId, groupId)
  }
}
