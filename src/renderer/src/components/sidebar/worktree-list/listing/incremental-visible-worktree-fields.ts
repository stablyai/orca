import type { WorktreeWithInlineLineage } from '../../../../../../shared/worktree/lineage/workspace-lineage-graph'
import type { Worktree } from '../../../../../../shared/worktree/types'

/** Rows that can replace each other without changing sidebar visibility. */
export function haveSameVisibilityFields(
  a: Worktree,
  b: Worktree,
  checkBranchAndHead: boolean,
  checkLinkedPR: boolean
): boolean {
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
    (!checkBranchAndHead || (a.branch === b.branch && a.head === b.head)) &&
    (!checkLinkedPR || (a.linkedPR === b.linkedPR && a.suppressedGitHubPR === b.suppressedGitHubPR))
  )
}
