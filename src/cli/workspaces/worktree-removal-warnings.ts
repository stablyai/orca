import {
  formatArchiveHookOverride,
  type ArchiveHookOverride,
  type ArchiveHookSkipped
} from '../../shared/worktree/removal/archive-hook-removal-gate'

type HookWarningResult = {
  warning?: string
  archiveHookOverride?: ArchiveHookOverride
  archiveHookSkipped?: ArchiveHookSkipped
}

type PreservedBranchResult = {
  preservedBranch?: {
    branchName: string
  }
}

export function printHookWarning(result: HookWarningResult, json: boolean): void {
  if (json) {
    return
  }
  if (result.warning) {
    console.error(`warning: ${result.warning}`)
  } else if (result.archiveHookSkipped) {
    const message =
      result.archiveHookSkipped.reason === 'checkout-missing'
        ? "archive script didn't run because the worktree checkout was already missing."
        : 'archive script skipped; pass --run-hooks to run it.'
    console.error(`warning: ${message}`)
  }
  // A waived archive failure must remain visible after the checkout is deleted.
  if (result.archiveHookOverride) {
    console.error(`warning: ${formatArchiveHookOverride(result.archiveHookOverride)}`)
  }
}

export function printPreservedBranchWarning(result: PreservedBranchResult, json: boolean): void {
  if (!json && result.preservedBranch) {
    console.error(
      `warning: local branch "${result.preservedBranch.branchName}" was kept because Git could not safely delete it`
    )
  }
}
