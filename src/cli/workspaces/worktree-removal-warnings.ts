import type { RuntimeWorktreeRemoveResult } from '#shared/worktree/catalog/runtime-worktree-contracts'
import { terminalSafeLine } from '#shared/terminal/output/terminal-safe-text'
import type { WorktreeAtRiskLocalFiles } from '#shared/worktree/removal/at-risk-local-files'
import type { WorktreeBranchDeleteOutcome } from '../../shared/worktree/create-types'
import {
  formatArchiveHookOverride,
  type ArchiveHookOverride,
  type ArchiveHookSkipped
} from '../../shared/worktree/removal/archive-hook-removal-gate'
import { reportedLocalOnlyFiles } from './worktree-removal-outcome'

type HookWarningResult = {
  warning?: string
  archiveHookOverride?: ArchiveHookOverride
  archiveHookSkipped?: ArchiveHookSkipped
}

type PreservedBranchResult = {
  branchDeleteOutcome?: WorktreeBranchDeleteOutcome
  preservedBranch?: {
    branchName: string
    reason?: 'detached-commits' | 'protected' | 'unverified'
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
        : result.archiveHookSkipped.reason === 'not-attempted'
          ? "archive script didn't run because the unregistered worktree checkout was deleted directly; run the archive script manually from the repository if cleanup is still needed."
          : result.archiveHookSkipped.reason === 'checkout-only'
            ? "archive script didn't run because only the deleted checkout's orca.yaml has it and the project root has no orca.yaml; save it in Project Settings › Hooks in Orca to run it before the next removal."
            : "archive script didn't run; pass --run-hooks to run it, or run it manually from the repository."
    console.error(`warning: ${message}`)
  }
  // A waived archive failure must remain visible after the checkout is deleted.
  if (result.archiveHookOverride) {
    console.error(`warning: ${formatArchiveHookOverride(result.archiveHookOverride)}`)
  }
}

export function printPreservedBranchWarning(result: PreservedBranchResult, json: boolean): void {
  if (json) {
    return
  }
  if (result.preservedBranch) {
    const { branchName, reason } = result.preservedBranch
    if (reason === 'protected' || reason === 'unverified') {
      console.error(
        reason === 'protected'
          ? `warning: kept protected branch "${branchName}"`
          : `warning: kept "${branchName}" because Git could not verify the default branch`
      )
      return
    }
    console.error(
      reason === 'detached-commits'
        ? `warning: saved the workspace's unpushed commits on new local branch "${branchName}"`
        : `warning: local branch "${branchName}" was kept because Git could not safely delete it`
    )
    return
  }
  if (result.branchDeleteOutcome === 'checked-out') {
    console.error('warning: local branch was kept because it is checked out in another worktree')
  }
}

type RemovedLocalOnlyFilesResult = Pick<
  RuntimeWorktreeRemoveResult,
  | 'removed'
  | 'removing'
  | 'stopsCaller'
  | 'replacementCheckoutAtPath'
  | 'replacementCheckoutUnconfirmed'
>

export function printRemovedLocalOnlyFilesWarning(
  localOnlyFiles: WorktreeAtRiskLocalFiles | null,
  result: RemovedLocalOnlyFilesResult,
  json: boolean
): void {
  if (json) {
    return
  }
  const reported = reportedLocalOnlyFiles(localOnlyFiles, result)
  if (!reported) {
    return
  }
  const noun = reported.count === 1 ? 'local-only file' : 'local-only files'
  const header =
    result.removed === true
      ? `warning: removed ${reported.count} ${noun} the main checkout has no copy of:`
      : `warning: removal will delete ${reported.count} ${noun} the main checkout has no copy of:`
  const lines = [header, ...reported.paths.map((path) => `  ${terminalSafeLine(path)}`)]
  const remaining = reported.count - reported.paths.length
  if (remaining > 0) {
    lines.push(`  and ${remaining} more`)
  }
  if (!reported.complete) {
    lines.push(
      result.removed === true
        ? '  the check stopped early; more may have been removed'
        : '  the check stopped early; more may be deleted'
    )
  }
  console.error(lines.join('\n'))
}
