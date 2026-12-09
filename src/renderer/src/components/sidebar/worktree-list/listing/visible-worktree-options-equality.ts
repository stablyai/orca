import type { VisibleWorktreeOptions } from './compute-visible-worktrees'

function sameOptionalStringList(
  a: readonly string[] | undefined,
  b: readonly string[] | undefined
): boolean {
  return (
    a === b ||
    (a !== undefined && b !== undefined && a.length === b.length && a.every((v, i) => v === b[i]))
  )
}

/** Options that change no row's visibility keep the incremental fast path. */
export function haveSameVisibleOptions(
  a: VisibleWorktreeOptions,
  b: VisibleWorktreeOptions
): boolean {
  return (
    a.filterRepoIds === b.filterRepoIds &&
    a.showSleepingWorkspaces === b.showSleepingWorkspaces &&
    a.tabsByWorktree === b.tabsByWorktree &&
    a.ptyIdsByTabId === b.ptyIdsByTabId &&
    a.browserTabsByWorktree === b.browserTabsByWorktree &&
    a.worktreeIdsWithLiveAgent === b.worktreeIdsWithLiveAgent &&
    a.worktreeIdsWithStructuredChat === b.worktreeIdsWithStructuredChat &&
    a.sleepingSweepExemptWorktreeIds === b.sleepingSweepExemptWorktreeIds &&
    a.botListedWorktreeIdentities === b.botListedWorktreeIdentities &&
    a.hideDefaultBranchWorkspace === b.hideDefaultBranchWorkspace &&
    a.hideAutomationGeneratedWorkspaces === b.hideAutomationGeneratedWorkspaces &&
    a.hideCliCreatedWorkspaces === b.hideCliCreatedWorkspaces &&
    a.hideDetachedHeadWorkspaces === b.hideDetachedHeadWorkspaces &&
    a.hideWorkspacesFromOtherDevices === b.hideWorkspacesFromOtherDevices &&
    a.pairedDeviceIdsByEnvironment === b.pairedDeviceIdsByEnvironment &&
    a.alwaysShowDefaultBranchWorkspace === b.alwaysShowDefaultBranchWorkspace &&
    a.hideInactiveWorkspaces === b.hideInactiveWorkspaces &&
    a.inactiveWorkspaceDays === b.inactiveWorkspaceDays &&
    a.inactiveWorkspaceNow === b.inactiveWorkspaceNow &&
    a.lastVisitedAtByWorktreeId === b.lastVisitedAtByWorktreeId &&
    a.activeWorktreeId === b.activeWorktreeId &&
    a.worktreeActivityStamps === b.worktreeActivityStamps &&
    a.worktreeIdsWithUnfinishedAgent === b.worktreeIdsWithUnfinishedAgent &&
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
