import type { VisibleWorktreeOptions } from '@/lib/workspace/sidebar-visibility/compute-visible-worktrees'

function sameOptionalStringList(
  a: readonly string[] | undefined,
  b: readonly string[] | undefined
): boolean {
  return (
    a === b ||
    (a !== undefined && b !== undefined && a.length === b.length && a.every((v, i) => v === b[i]))
  )
}

export function haveSameVisibleOptions(
  a: VisibleWorktreeOptions,
  b: VisibleWorktreeOptions
): boolean {
  return (
    a.filterRepoIds === b.filterRepoIds &&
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
    a.relayedWslCopies === b.relayedWslCopies &&
    a.unusedBareStores === b.unusedBareStores &&
    a.hideDefaultBranchWorkspace === b.hideDefaultBranchWorkspace &&
    a.hideAutomationGeneratedWorkspaces === b.hideAutomationGeneratedWorkspaces &&
    a.hideCliCreatedWorkspaces === b.hideCliCreatedWorkspaces &&
    a.hideDetachedHeadWorkspaces === b.hideDetachedHeadWorkspaces &&
    a.hideWorkspacesFromOtherDevices === b.hideWorkspacesFromOtherDevices &&
    a.hideWorkspacesByStatus === b.hideWorkspacesByStatus &&
    sameOptionalStringList(a.hiddenWorkspaceStatusIds, b.hiddenWorkspaceStatusIds) &&
    a.statusColumns === b.statusColumns &&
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
