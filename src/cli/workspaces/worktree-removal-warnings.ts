import type { WorktreeRemovalReceipt } from './worktree-removal-request'
import {
  formatArchiveHookOverride,
  type ArchiveHookOverride
} from '../../shared/worktree/removal/archive-hook-removal-gate'
import type { RuntimeRpcSuccess } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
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
  response: RuntimeRpcSuccess<WorktreeRemovalReceipt>,
  json: boolean,
  force: boolean,
  description?: string
): void {
  const { result } = response
  printHookWarning(result, json)
  printPreservedBranchWarning(result, json)
  const children = Array.isArray(result.detachedChildWorktreeIds)
    ? result.detachedChildWorktreeIds
    : undefined
  const warning =
    force && result.removed && !result.removing && !children
      ? 'The host did not report which children were detached. Inspect the remaining workspaces and update Orca for detachment reports.'
      : undefined
  printResult(
    warning
      ? {
          ...response,
          result: { ...result, warning: [result.warning, warning].filter(Boolean).join(' ') }
        }
      : response,
    json,
    (value) =>
      value.removing
        ? 'removed: false\nOrca is still deleting the checkout in the background.'
        : value.removed === true
          ? [
              'removed: true',
              ...(description ? [description] : []),
              ...(children?.length ? ['Detached child worktrees', ...children] : []),
              ...(warning ? [`warning: ${warning}`] : [])
            ].join('\n')
          : 'Removal is not confirmed.'
  )
}
