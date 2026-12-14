import { getIndexedAllWorktrees } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import { withoutHiddenVmWorktrees } from '@/runtime/ephemeral-vm/vm-create-hidden-checkouts'
import type { PendingVmCheckoutIndex } from '../../../../../../shared/remote-runtime/ephemeral-vm-store/pending-vm-checkouts'
import type { SidebarLineageParentIdentities } from '../../../../../../shared/sidebar-list/lineage/worktree-lineage-projection'
import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import type { WorktreeWithInlineLineage } from '../../../../../../shared/worktree/lineage/workspace-lineage-graph'
import type { WorktreeLineage } from '../../../../../../shared/worktree/lineage-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { computeVisibleWorktrees, type VisibleWorktreeOptions } from './compute-visible-worktrees'
import { countRepoStats } from './incremental-stamp-sort-delta'

export type IncrementalVisibleWorktreesState = {
  readonly rowsByRepo: Record<string, Worktree[]>
  readonly sortedIds: readonly string[]
  readonly options: VisibleWorktreeOptions
  readonly hiddenVmCheckouts: PendingVmCheckoutIndex
  readonly visibleWorktrees: Worktree[]
  readonly repoKeyCount: number
  readonly hasSameHostDuplicates: boolean
}

type WorktreeReplacement = { prev: Worktree; next: Worktree }

function sameOptionalStringList(
  a: readonly string[] | undefined,
  b: readonly string[] | undefined
): boolean {
  return (
    a === b ||
    (a !== undefined && b !== undefined && a.length === b.length && a.every((v, i) => v === b[i]))
  )
}

function haveSameVisibleOptions(a: VisibleWorktreeOptions, b: VisibleWorktreeOptions): boolean {
  return (
    a.filterRepoIds === b.filterRepoIds &&
    a.filterProjectGroupIds === b.filterProjectGroupIds &&
    a.folderGroupIdByWorkspaceId === b.folderGroupIdByWorkspaceId &&
    a.repoOf === b.repoOf &&
    a.showSleepingWorkspaces === b.showSleepingWorkspaces &&
    a.tabsByWorktree === b.tabsByWorktree &&
    a.ptyIdsByTabId === b.ptyIdsByTabId &&
    a.worktreeIdsWithLivePty === b.worktreeIdsWithLivePty &&
    a.browserTabsByWorktree === b.browserTabsByWorktree &&
    a.worktreeIdsWithLiveAgent === b.worktreeIdsWithLiveAgent &&
    a.worktreeIdsWithStructuredChat === b.worktreeIdsWithStructuredChat &&
    a.sleepingSweepExemptWorktreeIds === b.sleepingSweepExemptWorktreeIds &&
    a.windowOwnership === b.windowOwnership &&
    a.thisWindowKey === b.thisWindowKey &&
    a.hidePoppedOutWorkspaces === b.hidePoppedOutWorkspaces &&
    a.botListedWorktreeIdentities === b.botListedWorktreeIdentities &&
    a.hideDefaultBranchWorkspace === b.hideDefaultBranchWorkspace &&
    a.hideAutomationGeneratedWorkspaces === b.hideAutomationGeneratedWorkspaces &&
    a.hideCliCreatedWorkspaces === b.hideCliCreatedWorkspaces &&
    a.hideDetachedHeadWorkspaces === b.hideDetachedHeadWorkspaces &&
    a.hideWorkspacesFromOtherDevices === b.hideWorkspacesFromOtherDevices &&
    a.pairedDeviceIdsByEnvironment === b.pairedDeviceIdsByEnvironment &&
    a.alwaysShowDefaultBranchWorkspace === b.alwaysShowDefaultBranchWorkspace &&
    a.repoMap === b.repoMap &&
    a.hiddenProjects === b.hiddenProjects &&
    a.workspaceHostScope === b.workspaceHostScope &&
    a.visibleWorkspaceHostIds === b.visibleWorkspaceHostIds &&
    a.defaultHostId === b.defaultHostId &&
    a.worktreeLineageById === b.worktreeLineageById &&
    a.lineageParentIdentities === b.lineageParentIdentities &&
    a.injectLineageAncestors === b.injectLineageAncestors &&
    a.preserveLineageParentOrder === b.preserveLineageParentOrder &&
    a.sortedByHostIdentity === b.sortedByHostIdentity &&
    sameOptionalStringList(a.forcedVisibleWorktreeIds, b.forcedVisibleWorktreeIds)
  )
}

function haveSameVisibilityFields(a: Worktree, b: Worktree, checkBranchAndHead: boolean): boolean {
  return (
    a.id === b.id &&
    a.instanceId === b.instanceId &&
    a.hostId === b.hostId &&
    a.repoId === b.repoId &&
    a.path === b.path &&
    a.isArchived === b.isArchived &&
    a.removing === b.removing &&
    a.removalRecorded === b.removalRecorded &&
    a.isMainWorktree === b.isMainWorktree &&
    a.ephemeralVmCheckoutMode === b.ephemeralVmCheckoutMode &&
    a.automationProvenance === b.automationProvenance &&
    a.cliProvenance === b.cliProvenance &&
    a.creatorProvenance === b.creatorProvenance &&
    a.runtimeOwnerEnvironmentId === b.runtimeOwnerEnvironmentId &&
    a.taskFolderMembers === b.taskFolderMembers &&
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: resolved rows may carry inline lineage read by getSameStoreLineageParent.
    (a as WorktreeWithInlineLineage).lineage === (b as WorktreeWithInlineLineage).lineage &&
    (!checkBranchAndHead || (a.branch === b.branch && a.head === b.head))
  )
}

function hasNoLineage(
  worktreeLineageById: Record<string, WorktreeLineage>,
  lineageParentIdentities: SidebarLineageParentIdentities | undefined
): boolean {
  return (
    (!lineageParentIdentities || lineageParentIdentities.size === 0) &&
    Object.keys(worktreeLineageById).length === 0
  )
}

function collectVisibilitySafeReplacements(
  prevByRepo: Record<string, Worktree[]>,
  prevRepoKeyCount: number,
  nextByRepo: Record<string, Worktree[]>,
  checkBranchAndHead: boolean
): WorktreeReplacement[] | 'fallback' {
  if (prevByRepo === nextByRepo) {
    return []
  }
  let matchedPrevKeys = 0
  const replacements: WorktreeReplacement[] = []
  for (const repoId in nextByRepo) {
    if (!Object.hasOwn(nextByRepo, repoId)) {
      continue
    }
    if (!Object.hasOwn(prevByRepo, repoId)) {
      return 'fallback'
    }
    matchedPrevKeys += 1
    const prevList = prevByRepo[repoId]
    const nextList = nextByRepo[repoId]
    if (prevList === nextList) {
      continue
    }
    if (prevList.length !== nextList.length) {
      return 'fallback'
    }
    for (let i = 0; i < nextList.length; i += 1) {
      const prevW = prevList[i]
      const nextW = nextList[i]
      if (prevW === nextW) {
        continue
      }
      if (!haveSameVisibilityFields(prevW, nextW, checkBranchAndHead)) {
        return 'fallback'
      }
      replacements.push({ prev: prevW, next: nextW })
    }
  }
  return matchedPrevKeys < prevRepoKeyCount ? 'fallback' : replacements
}

function applyReplacementsInOrder(
  prevVisible: Worktree[],
  replacements: readonly WorktreeReplacement[]
): Worktree[] {
  if (replacements.length === 0) {
    return prevVisible
  }
  if (replacements.length === 1) {
    const idx = prevVisible.indexOf(replacements[0].prev)
    if (idx === -1) {
      return prevVisible
    }
    const next = prevVisible.slice()
    next[idx] = replacements[0].next
    return next
  }
  const byPrev = new Map(replacements.map((entry) => [entry.prev, entry.next]))
  let next: Worktree[] | null = null
  for (let i = 0; i < prevVisible.length; i += 1) {
    const replacement = byPrev.get(prevVisible[i])
    if (replacement !== undefined) {
      next ??= prevVisible.slice()
      next[i] = replacement
    }
  }
  return next ?? prevVisible
}

function reorderVisibleBySortedHostIdentities(
  prevVisible: Worktree[],
  replacements: readonly WorktreeReplacement[],
  sortedIds: readonly string[]
): Worktree[] | null {
  const byPrev =
    replacements.length > 0
      ? new Map(replacements.map((entry) => [entry.prev, entry.next]))
      : undefined
  const visibleByIdentity = new Map<string, Worktree>()
  for (const prevRow of prevVisible) {
    const row = byPrev?.get(prevRow) ?? prevRow
    visibleByIdentity.set(getWorktreeHostIdentity(row), row)
  }
  const nextVisible: Worktree[] = []
  let identical = true
  for (const id of sortedIds) {
    const row = visibleByIdentity.get(id)
    if (row !== undefined) {
      visibleByIdentity.delete(id)
      if (identical && prevVisible[nextVisible.length] !== row) {
        identical = false
      }
      nextVisible.push(row)
    }
  }
  // Multiple unranked rows must keep catalog order, not prior ranked order.
  if (visibleByIdentity.size > 1) {
    return null
  }
  for (const row of visibleByIdentity.values()) {
    if (identical && prevVisible[nextVisible.length] !== row) {
      identical = false
    }
    nextVisible.push(row)
  }
  return identical && nextVisible.length === prevVisible.length ? prevVisible : nextVisible
}

function fullComputeVisibleWorktrees(
  worktreesByRepo: Record<string, Worktree[]>,
  sortedIds: readonly string[],
  options: VisibleWorktreeOptions,
  hiddenVmCheckouts: PendingVmCheckoutIndex
): IncrementalVisibleWorktreesState {
  const indexedAll = getIndexedAllWorktrees(worktreesByRepo)
  const { rawCount, repoKeyCount } = countRepoStats(worktreesByRepo)
  const visibleWorktrees = withoutHiddenVmWorktrees(
    computeVisibleWorktrees(worktreesByRepo, sortedIds, options),
    hiddenVmCheckouts
  )
  return {
    rowsByRepo: worktreesByRepo,
    sortedIds,
    options,
    hiddenVmCheckouts,
    visibleWorktrees,
    repoKeyCount,
    hasSameHostDuplicates: rawCount !== indexedAll.length
  }
}

export function createIncrementalVisibleWorktreesTracker() {
  let committed: IncrementalVisibleWorktreesState | null = null
  return {
    advance: (
      worktreesByRepo: Record<string, Worktree[]>,
      sortedIds: readonly string[],
      options: VisibleWorktreeOptions,
      hiddenVmCheckouts: PendingVmCheckoutIndex
    ) =>
      advanceIncrementalVisibleWorktrees(
        committed,
        worktreesByRepo,
        sortedIds,
        options,
        hiddenVmCheckouts
      ),
    commit: (state: IncrementalVisibleWorktreesState): void => {
      committed = state
    }
  }
}
export function advanceIncrementalVisibleWorktrees(
  prev: IncrementalVisibleWorktreesState | null,
  worktreesByRepo: Record<string, Worktree[]>,
  sortedIds: readonly string[],
  options: VisibleWorktreeOptions,
  hiddenVmCheckouts: PendingVmCheckoutIndex
): IncrementalVisibleWorktreesState {
  if (
    !prev ||
    prev.hasSameHostDuplicates ||
    prev.hiddenVmCheckouts !== hiddenVmCheckouts ||
    !haveSameVisibleOptions(prev.options, options)
  ) {
    return fullComputeVisibleWorktrees(worktreesByRepo, sortedIds, options, hiddenVmCheckouts)
  }

  const checkBranchAndHead =
    options.hideDefaultBranchWorkspace || options.hideDetachedHeadWorkspaces
  const replacements = collectVisibilitySafeReplacements(
    prev.rowsByRepo,
    prev.repoKeyCount,
    worktreesByRepo,
    checkBranchAndHead
  )
  if (replacements === 'fallback') {
    return fullComputeVisibleWorktrees(worktreesByRepo, sortedIds, options, hiddenVmCheckouts)
  }

  if (prev.sortedIds === sortedIds) {
    return {
      ...prev,
      rowsByRepo: worktreesByRepo,
      sortedIds,
      options,
      hiddenVmCheckouts,
      visibleWorktrees: applyReplacementsInOrder(prev.visibleWorktrees, replacements)
    }
  }

  if (
    options.sortedByHostIdentity &&
    hasNoLineage(options.worktreeLineageById, options.lineageParentIdentities)
  ) {
    const visibleWorktrees = reorderVisibleBySortedHostIdentities(
      prev.visibleWorktrees,
      replacements,
      sortedIds
    )
    if (visibleWorktrees !== null) {
      return {
        ...prev,
        rowsByRepo: worktreesByRepo,
        sortedIds,
        options,
        hiddenVmCheckouts,
        visibleWorktrees
      }
    }
  }

  return fullComputeVisibleWorktrees(worktreesByRepo, sortedIds, options, hiddenVmCheckouts)
}
