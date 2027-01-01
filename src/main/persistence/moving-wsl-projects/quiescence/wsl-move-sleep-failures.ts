/**
 * The workspaces a move's Sleep left awake. Saved rows can outlive their workspace (a worktree
 * removed outside Orca), and Sleep cannot find one; it is skipped only when proven gone with no
 * terminal or chat of it left. The move's exit proof still covers every skipped one.
 */
import {
  AGENT_SESSION_MOVE_PAUSE_REFUSALS,
  type AgentSessionWorkspaceSleepResult
} from '#shared/agent-session/lifecycle/stopping/agent-session-workspace-sleep'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import type { WorkspaceSleepOutcome } from '#shared/workspace/lifecycle/workspace-sleep'
import type { WslMovePauseReason } from '#shared/wsl-move/wsl-move-pause-reason'
import { WORKSPACE_SELECTOR_NOT_FOUND } from '../../../runtime/workspaces/catalog/workspace-selector-candidates'
import type { WslMoveSleepResult } from './wsl-move-quiesce'
import { wslMoveTerminalStopCause } from './wsl-move-terminal-stop-cause'
import {
  wslMoveRemovedWorkspaces,
  type WslMoveRemovedWorkspaceFacts
} from './wsl-move-removed-workspace'

// When several workspaces failed, the first of these names the move's reason.
const REASON_ORDER = [
  ...AGENT_SESSION_MOVE_PAUSE_REFUSALS,
  'chat_unproven',
  'terminal_stop',
  'workspace_not_found'
] as const

export type WslMoveSleepFacts = WslMoveRemovedWorkspaceFacts & {
  /** What this pause's earlier attempts already paused. */
  pausedIds: readonly string[]
  /** Stops the workspace's chats on this computer, outside Sleep's queue. */
  stopChats: (worktreeId: string) => Promise<AgentSessionWorkspaceSleepResult>
}

export async function wslMoveSleepFailures(
  slept: readonly WorkspaceSleepOutcome[],
  facts: WslMoveSleepFacts
): Promise<WslMoveSleepResult> {
  const outcomes = await Promise.all(slept.map((outcome) => withChatsChecked(outcome, facts)))
  const verdicts = await wslMoveRemovedWorkspaces(
    outcomes.filter(onlyMissing).map((outcome) => outcome.worktreeId),
    facts,
    [
      ...facts.pausedIds,
      ...outcomes.filter((outcome) => !stayedAwake(outcome)).map((outcome) => outcome.worktreeId)
    ]
  )
  const failed = outcomes.filter(
    (outcome) => stayedAwake(outcome) && verdicts.get(outcome.worktreeId) !== 'removed'
  )
  const unprovenChatIds = outcomes.flatMap(({ receipts }) =>
    receipts.flatMap((receipt) => receipt.unprovenSessionIds ?? [])
  )
  const unproven = unprovenChatIds.length > 0 ? { unprovenChatIds } : {}
  if (failed.length === 0) {
    return { failedWorktreeIds: [], ...unproven }
  }
  const reasons = new Set(failed.flatMap(failureReasons))
  const pauseReason = REASON_ORDER.find((reason) => reasons.has(reason)) ?? 'other'
  const [missing] = failed.flatMap(({ worktreeId }) => verdicts.get(worktreeId) ?? [])
  return {
    ...unproven,
    failedWorktreeIds: failed.map((outcome) => outcome.worktreeId),
    pauseReason,
    ...(pauseReason === 'terminal_stop'
      ? {
          terminalStopCause: wslMoveTerminalStopCause(
            failed.flatMap((outcome) =>
              failureReasons(outcome).includes('terminal_stop') ? (outcome.failure ?? []) : []
            )
          )
        }
      : {}),
    ...(pauseReason === 'workspace_not_found' && missing && missing !== 'removed'
      ? { missingWorkspaceReason: missing }
      : {})
  }
}

/** A project id saved on two hosts makes Sleep look the workspace up first, so a removed one's chats
 *  were never reached: stop them here. */
async function withChatsChecked(
  outcome: WorkspaceSleepOutcome,
  { stopChats }: WslMoveSleepFacts
): Promise<WorkspaceSleepOutcome> {
  if (
    outcome.failure !== WORKSPACE_SELECTOR_NOT_FOUND ||
    outcome.chatFailed ||
    hasLocalReceipt(outcome)
  ) {
    return outcome
  }
  try {
    const { failures = [], ...stopped } = await stopChats(outcome.worktreeId)
    const chatMoveRefusals = failures.flatMap(({ moveRefusal }) => moveRefusal ?? [])
    return {
      ...outcome,
      chatFailed: failures.length > 0,
      ...(chatMoveRefusals.length > 0 ? { chatMoveRefusals } : {}),
      receipts: [...outcome.receipts, { executionHostId: LOCAL_EXECUTION_HOST_ID, ...stopped }]
    }
  } catch {
    return { ...outcome, chatFailed: true }
  }
}

function hasLocalReceipt(outcome: WorkspaceSleepOutcome): boolean {
  return outcome.receipts.some((receipt) => receipt.executionHostId === LOCAL_EXECUTION_HOST_ID)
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
    hasLocalReceipt(outcome)
  )
}

function failureReasons(outcome: WorkspaceSleepOutcome): readonly WslMovePauseReason[] {
  if (outcome.chatFailed) {
    return outcome.chatMoveRefusals ?? ['chat_unproven']
  }
  if (!outcome.failure) {
    return ['other']
  }
  return [
    outcome.failure === WORKSPACE_SELECTOR_NOT_FOUND ? 'workspace_not_found' : 'terminal_stop'
  ]
}
