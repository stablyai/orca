/**
 * The workspaces a move's Sleep left awake. Saved rows can outlive their workspace (a worktree
 * removed outside Orca), and Sleep cannot find one; it is skipped only when proven gone with no
 * terminal or chat of it left. The move's exit proof still covers every skipped one.
 */
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { WorkspaceSleepOutcome } from '../../../../shared/workspace/lifecycle/workspace-sleep'
import type { WslMovePauseReason } from '../../../../shared/wsl-move/wsl-move-pause-reason'
import { WORKSPACE_SELECTOR_NOT_FOUND } from '../../../runtime/workspaces/catalog/workspace-selector-candidates'
import type { WslMoveSleepResult } from './wsl-move-quiesce'
import {
  wslMoveRemovedWorkspaces,
  type WslMoveRemovedWorkspaceFacts
} from './wsl-move-removed-workspace'

// When several workspaces failed, the first of these names the move's reason.
const REASON_ORDER = ['chat_unproven', 'terminal_stop', 'workspace_not_found'] as const

export async function wslMoveSleepFailures(
  outcomes: readonly WorkspaceSleepOutcome[],
  facts: WslMoveRemovedWorkspaceFacts
): Promise<WslMoveSleepResult> {
  const removed = await wslMoveRemovedWorkspaces(
    outcomes.filter(onlyMissing).map((outcome) => outcome.worktreeId),
    facts,
    outcomes.filter((outcome) => !stayedAwake(outcome)).map((outcome) => outcome.worktreeId)
  )
  const failed = outcomes.filter(
    (outcome) => stayedAwake(outcome) && !removed.has(outcome.worktreeId)
  )
  if (failed.length === 0) {
    return { failedWorktreeIds: [] }
  }
  const reasons = new Set(failed.map(failureReason))
  return {
    failedWorktreeIds: failed.map((outcome) => outcome.worktreeId),
    pauseReason: REASON_ORDER.find((reason) => reasons.has(reason)) ?? 'other'
  }
}

function stayedAwake(outcome: WorkspaceSleepOutcome): boolean {
  return outcome.chatFailed || Boolean(outcome.vmSuspendFailure) || Boolean(outcome.failure)
}

/** Not found, with its chats checked: only a local receipt says this computer looked at them. */
function onlyMissing(outcome: WorkspaceSleepOutcome): boolean {
  return (
    outcome.failure === WORKSPACE_SELECTOR_NOT_FOUND &&
    !outcome.chatFailed &&
    !outcome.vmSuspendFailure &&
    outcome.receipts.some((receipt) => receipt.executionHostId === LOCAL_EXECUTION_HOST_ID)
  )
}

function failureReason(outcome: WorkspaceSleepOutcome): WslMovePauseReason {
  if (outcome.chatFailed) {
    return 'chat_unproven'
  }
  if (!outcome.failure) {
    return 'other'
  }
  return outcome.failure === WORKSPACE_SELECTOR_NOT_FOUND ? 'workspace_not_found' : 'terminal_stop'
}
