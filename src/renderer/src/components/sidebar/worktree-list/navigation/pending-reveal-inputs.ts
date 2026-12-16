import { supersedeVirtualizedScrollAnchorRestore } from '@/lib/list-interaction/virtualized-scrolling/requestVirtualizedScrollAnchorRecord'
import { getSidebarRowRevealAncestorKeys } from './reveal-ancestors'
import type { WorktreeOccurrencePlan } from '../../../../../../shared/sidebar-list/lineage/worktree-occurrence-plan'
import { useLayoutEffect, type RefObject } from 'react'
import type { Virtualizer } from '@tanstack/react-virtual'
import type { AppState } from '@/store/types'
import { getIndexedWorktreesById } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import type {
  PendingSidebarRowReveal,
  PendingSidebarWorktreeReveal
} from '@/store/slices/ui/ui-slice-contract-core'
import type { FolderWorkspace } from '../../../../../../shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '../../../../../../shared/project/groups/project-group-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { WorkspaceStatusDefinition, Worktree } from '../../../../../../shared/worktree/types'
import type { WorktreeLineage } from '../../../../../../shared/worktree/lineage-types'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { RenderRow } from '../listing/render-row'
import type { ProjectGroupingModel } from '../../../../../../shared/sidebar-list/sections/project-section-grouping'
import type {
  PinnedWorktreeDisplayPolicy,
  WorktreeGroupBy
} from '../../../../../../shared/sidebar-list/row-types'
import { getFolderWorkspaceRevealGroupKeys, sidebarWorkspaceStillExists } from './folder-reveal'
import {
  findPreferredRenderRowIndexForWorktree,
  findPreferredRenderRowIndexForWorktreeIdentity,
  rowKeyMatchesRenderRow
} from './render-row-lookup'
import { getWorktreeRevealCollapsedGroupKeys } from './worktree-reveal-group-keys'
import { useAppStore } from '@/store'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { appStoreActions } from '@/store/actions'
import { indexHiddenProjects } from '../../../../../../shared/project/catalog/hidden-projects'
import { readSidebarWorkspaceOwner } from '../../sidebar-reveal-target-state'
import { requestScrollToCurrentWorkspaceReveal } from '@/lib/workspace/navigation/scroll-to-current-workspace-status'
import { selectSidebarBotsShown, selectSidebarCycleOrigin } from './sidebar-keyboard-cycle-state'
import { isActiveSidebarWorkspace } from '../../../../../../shared/sidebar-list/selection/active-workspace'

export const MAX_REVEAL_RETRIES = 8

export type PendingSidebarRevealArgs = {
  occurrencePlan: WorktreeOccurrencePlan<Worktree>
  pendingRevealWorktree: PendingSidebarWorktreeReveal | null
  pendingRevealSidebarRow: PendingSidebarRowReveal | null
  clearPendingRevealWorktreeId: (expected?: PendingSidebarWorktreeReveal | null) => void
  clearPendingRevealSidebarRow: (expected?: PendingSidebarRowReveal | null) => void
  agentSendTargetWorktreeId: string | null
  renderRows: RenderRow[]
  virtualizer: Virtualizer<HTMLDivElement, HTMLDivElement> | null
  scrollRef: RefObject<HTMLDivElement | null>
  worktrees: Worktree[]
  folderWorkspaces: readonly FolderWorkspace[]
  repoMap: Map<string, Repo>
  worktreeMap: Map<string, Worktree>
  worktreeLineageById: Record<string, WorktreeLineage>
  collapsedGroups: Set<string>
  toggleGroup: (key: string) => void
  groupBy: WorktreeGroupBy
  pinnedDisplayPolicy: PinnedWorktreeDisplayPolicy
  defaultHostId: ExecutionHostId
  prCache: AppState['prCache'] | null
  workspaceStatuses: readonly WorkspaceStatusDefinition[]
  settings: AppState['settings']
  projectGroups: readonly ProjectGroup[]
  projectGrouping?: ProjectGroupingModel
  flashRevealedRow: (rowKey: string) => void
  markRevealScroll: (targetTop: number) => void
  schedulePendingRevealFrame: (callback: FrameRequestCallback) => void
  cancelPendingRevealFrames: () => void
}

export function expandGroupsForWorktreeReveal(
  args: PendingSidebarRevealArgs,
  worktreeId: string,
  executionHostId?: ExecutionHostId
): void {
  const hostScopedGroups = args.renderRows.some(
    (row) => row.type === 'host-header' || (row.type === 'header' && row.collapseKey !== undefined)
  )
  const folderGroupKeys = getFolderWorkspaceRevealGroupKeys(
    worktreeId,
    args.folderWorkspaces,
    args.projectGroups,
    {
      groupBy: args.groupBy,
      workspaceStatuses: args.workspaceStatuses,
      defaultHostId: args.defaultHostId,
      hostScopedGroups,
      executionHostId
    }
  )
  if (folderGroupKeys.length > 0) {
    for (const groupKey of folderGroupKeys) {
      if (args.collapsedGroups.has(groupKey)) {
        args.toggleGroup(groupKey)
      }
    }
    return
  }
  const targetWorktree = args.worktrees.find(
    (worktree) =>
      worktree.id === worktreeId &&
      (!executionHostId || !worktree.hostId || worktree.hostId === executionHostId)
  )
  if (!targetWorktree) {
    return
  }
  for (const groupKey of getWorktreeRevealCollapsedGroupKeys({
    ...args,
    worktree: targetWorktree,
    hostScopedGroups
  })) {
    args.toggleGroup(groupKey)
  }
}

/** A bot's home or worker line is the Bots section's row, never this list's: a reveal of it here
 *  would open repo groups for nothing and wait forever for a row that never renders. */
export function isPendingRevealOwnedOutsideProjects(
  request: PendingSidebarWorktreeReveal
): boolean {
  return (
    !request.rowKey &&
    readSidebarWorkspaceOwner(request.worktreeId, request.executionHostId).section !== 'projects'
  )
}

export function cancelPendingProjectsReveal(): void {
  const { pendingRevealSidebarRow, pendingRevealWorktree, agentSendPopoverTargetMode } =
    useAppStore.getState()
  if (pendingRevealSidebarRow) {
    appStoreActions.clearPendingRevealSidebarRow(pendingRevealSidebarRow)
  }
  if (
    pendingRevealWorktree &&
    (agentSendPopoverTargetMode?.worktreeId === pendingRevealWorktree.worktreeId ||
      !isPendingRevealOwnedOutsideProjects(pendingRevealWorktree))
  ) {
    appStoreActions.clearPendingRevealWorktreeId(pendingRevealWorktree)
  }
}

// A runtime can select an SSH row. Resolve ownership on the host the row actually lists.
export function readActiveBotWorkerLines(
  entries: readonly { id: string; home: { id: string } }[]
): { homeId: string; lineId: string }[] {
  const state = useAppStore.getState()
  const worktreeId = selectSidebarCycleOrigin(state)
  if (!worktreeId) {
    return []
  }
  const active = { worktreeId, hostId: state.activeWorkspaceExecutionHostId ?? null }
  const rows = getIndexedWorktreesById(selectWorktreesByRepo(state), worktreeId)
  const matches = rows.filter((row) => isActiveSidebarWorkspace(row, active))
  const hosts = rows.length ? matches.map((row) => row.hostId ?? null) : [active.hostId]
  return hosts.flatMap((hostId) => {
    const target = readSidebarWorkspaceOwner(worktreeId, hostId)
    if (target.section !== 'bots' || !target.worker) {
      return []
    }
    const home = entries.find((e) => e.id === target.entryKey)?.home
    const line = target.worker.ancestors[0] ?? target.worker
    return home ? [{ homeId: home.id, lineId: line.id }] : []
  })
}

function targetsBots(request: PendingSidebarWorktreeReveal): boolean {
  return (
    !request.rowKey &&
    useAppStore.getState().agentSendPopoverTargetMode?.worktreeId !== request.worktreeId &&
    readSidebarWorkspaceOwner(request.worktreeId, request.executionHostId).section === 'bots'
  )
}

export function cancelBotsReveal(request = useAppStore.getState().pendingRevealWorktree): void {
  if (request && targetsBots(request)) {
    appStoreActions.clearPendingRevealWorktreeId(request)
  }
}

// An empty Projects list has no viewport to discard the request.
export function useDropInactiveBotsReveal(): void {
  const request = useAppStoreFields(['activeView', 'pendingRevealWorktree'], (s) =>
    s.activeView === 'terminal' ? null : s.pendingRevealWorktree
  )
  useLayoutEffect(() => cancelBotsReveal(request), [request])
}

// Leave the current bot's request in the store until its lazy section can consume it.
export function isPendingBotsReveal(request: PendingSidebarWorktreeReveal): boolean {
  const state = useAppStore.getState()
  return (
    state.activeView === 'terminal' &&
    selectSidebarBotsShown(state) &&
    selectSidebarCycleOrigin(state) === request.worktreeId &&
    (!request.executionHostId ||
      !state.activeWorkspaceExecutionHostId ||
      request.executionHostId === state.activeWorkspaceExecutionHostId) &&
    targetsBots(request)
  )
}

export function handPendingRevealToBots(request: PendingSidebarWorktreeReveal): void {
  if (useAppStore.getState().pendingRevealWorktree === request && isPendingBotsReveal(request)) {
    requestScrollToCurrentWorkspaceReveal({ highlight: request.highlight === true })
    appStoreActions.clearPendingRevealWorktreeId(request)
  }
}

export function resolvePendingSidebarReveal(args: {
  targetIndex: number
  targetWorktreeStillExists: boolean
}): 'scroll-and-clear' | 'clear' | 'keep-pending' {
  if (args.targetIndex !== -1) {
    return 'scroll-and-clear'
  }
  return args.targetWorktreeStillExists ? 'keep-pending' : 'clear'
}

// A hidden project's rows never render, so waiting for one would hold the request until unhide.
function isRevealTargetInHiddenProject(
  worktrees: readonly Worktree[],
  defaultHostId: ExecutionHostId,
  request: PendingSidebarWorktreeReveal
): boolean {
  const target = worktrees.find(
    (worktree) =>
      worktree.id === request.worktreeId &&
      (!request.executionHostId || !worktree.hostId || worktree.hostId === request.executionHostId)
  )
  // The sidebar's own default host, so the reveal and the rows agree on unstamped rows.
  return (
    target !== undefined &&
    indexHiddenProjects(useAppStore.getState().repos, defaultHostId).isRowHidden({
      repoId: target.repoId,
      hostId: target.hostId ?? request.executionHostId
    })
  )
}

export function resolvePendingWorktreeRevealTarget(
  args: Pick<
    PendingSidebarRevealArgs,
    | 'renderRows'
    | 'worktrees'
    | 'folderWorkspaces'
    | 'pinnedDisplayPolicy'
    | 'defaultHostId'
    | 'agentSendTargetWorktreeId'
  >,
  request: PendingSidebarWorktreeReveal
): { targetIndex: number; outcome: 'scroll-and-clear' | 'clear' | 'keep-pending' } {
  // Send to agent forces its target into this list, a bot's worker included: that row is revealed
  // here like any other (the Projects section unfolds for it, the list scrolls to it).
  if (
    args.agentSendTargetWorktreeId !== request.worktreeId &&
    isPendingRevealOwnedOutsideProjects(request)
  ) {
    return { targetIndex: -1, outcome: 'clear' }
  }
  const rowKey = request.rowKey
  const targetIndex = rowKey
    ? args.renderRows.findIndex((row) => rowKeyMatchesRenderRow(row, rowKey))
    : request.executionHostId
      ? findPreferredRenderRowIndexForWorktreeIdentity(
          args.renderRows,
          { id: request.worktreeId, hostId: request.executionHostId },
          args.pinnedDisplayPolicy
        )
      : findPreferredRenderRowIndexForWorktree(
          args.renderRows,
          request.worktreeId,
          args.pinnedDisplayPolicy
        )
  const outcome = rowKey
    ? targetIndex === -1
      ? 'clear'
      : 'scroll-and-clear'
    : resolvePendingSidebarReveal({
        targetIndex,
        targetWorktreeStillExists:
          sidebarWorkspaceStillExists(
            request.worktreeId,
            args.worktrees,
            selectFolderWorkspaces(args),
            request.executionHostId
          ) && !isRevealTargetInHiddenProject(args.worktrees, args.defaultHostId, request)
      })
  return { targetIndex, outcome }
}

export function preparePendingSidebarRowReveal(
  args: PendingSidebarRevealArgs,
  request: PendingSidebarRowReveal
): boolean {
  const isProjectHeaderTarget =
    request.rowKey.startsWith('project-group:') ||
    request.rowKey.startsWith('project:') ||
    request.rowKey.startsWith('repo:')
  if (isProjectHeaderTarget && args.groupBy !== 'repo') {
    return false
  }

  supersedeVirtualizedScrollAnchorRestore(args.scrollRef.current)
  let toggledAncestor = false
  for (const groupKey of getSidebarRowRevealAncestorKeys({
    rowKey: request.rowKey,
    repoMap: args.repoMap,
    projectGroups: args.projectGroups,
    projectGrouping: args.projectGrouping
  })) {
    if (args.collapsedGroups.has(groupKey)) {
      args.toggleGroup(groupKey)
      toggledAncestor = true
    }
  }
  return !toggledAncestor
}
