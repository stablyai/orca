import {
  formatArchiveHookOverride,
  type ArchiveHookOverride
} from '../../shared/worktree/removal/archive-hook-removal-gate'
import type { RuntimeRpcSuccess } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RuntimeWorktreeRemoveResult } from '../../shared/worktree/catalog/runtime-worktree-contracts'
import { printResult } from '../output/command-result-output'

type HookWarningResult = {
  warning?: string
  archiveHookOverride?: ArchiveHookOverride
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

export function printWorktreeRemovalResult(
  response: RuntimeRpcSuccess<RuntimeWorktreeRemoveResult>,
  json: boolean,
  childWorktreeIds: readonly string[] | undefined,
  description?: string
): void {
  const { result } = response
  printHookWarning(result, json)
  printPreservedBranchWarning(result, json)
  const detached =
    result.removed === true && !result.removing && childWorktreeIds?.length
      ? childWorktreeIds
      : undefined
  printResult<RuntimeWorktreeRemoveResult & { detachedChildWorktreeIds?: readonly string[] }>(
    detached
      ? { ...response, result: { ...result, detachedChildWorktreeIds: detached } }
      : response,
    json,
    (value) =>
      value.removing
        ? 'removed: false\nOrca is still deleting the checkout in the background.'
        : value.removed === true
          ? [
              'removed: true',
              ...(description ? [description] : []),
              ...(detached ? ['Detached child worktrees', ...detached] : [])
            ].join('\n')
          : 'Removal is not confirmed.'
  )
}
