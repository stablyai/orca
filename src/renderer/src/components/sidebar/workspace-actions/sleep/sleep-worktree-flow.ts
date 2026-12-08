import { toast } from 'sonner'
import { useAppStore } from '@/store'
import { translate } from '@/i18n/i18n'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import {
  mergeWorkspaceSleepChatHosts,
  workspaceSleepTargetKey,
  type WorkspaceSleepOutcome,
  type WorkspaceSleepTarget
} from '../../../../../../shared/workspace/lifecycle/workspace-sleep'
import { workspaceSleepTarget } from './workspace-sleep-target'

/** One per host asked to stop the workspace's chats. */
export type WorkspaceSleepResult = {
  workspaceId: string
  executionHostId: ExecutionHostId
  stoppedSessionIds: string[]
  /** The whole workspace slept and is still asleep. */
  completed: boolean
}

/** Main sleeps workspace hosts; this window follows notices and reports the outcome for every entrypoint. */
export async function runSleepWorktree(worktreeId: string): Promise<WorkspaceSleepResult[]> {
  return runSleepWorktrees([worktreeId])
}

function describeSleepFailure(error: unknown): string {
  const detail = error instanceof Error ? error.message : String(error)
  // Check twin ambiguity before terminal errors because its message also contains terminal_.
  if (detail.includes('ambiguous_terminal_owner')) {
    return translate(
      'auto.components.sidebar.sleep.worktree.flow.twin.unattributed',
      "Orca couldn't tell which host runs this workspace's terminals, so the workspace was kept open. Reconnect its hosts and try again."
    )
  }
  if (detail.includes('legacy')) {
    return translate(
      'auto.components.sidebar.sleep.worktree.flow.legacy.unverified',
      'The older host runtime could not confirm terminal shutdown. The workspace was kept open; update the host and try again.'
    )
  }
  if (
    detail.includes('terminal_') ||
    detail.includes('runtime') ||
    detail.includes('connection') ||
    detail.includes('Daemon')
  ) {
    return translate(
      'auto.components.sidebar.sleep.worktree.flow.host.unverified',
      'The host could not confirm terminal shutdown. The workspace was kept open; check the connection and try again.'
    )
  }
  return translate(
    'auto.components.sidebar.sleep.worktree.flow.retry',
    'The workspace was kept open. Try again; if the problem continues, check the host connection.'
  )
}

function describeVmSuspendFailure(): string {
  return translate(
    'auto.components.sidebar.sleep.worktree.flow.vm.running',
    "The workspace's terminals stopped, but its machine couldn't be suspended and is still running."
  )
}

function describeChatStopFailure(): string {
  return translate(
    'auto.components.sidebar.sleep.worktree.flow.chat.partial',
    'The host could not confirm the chat stopped. Other panels may have closed; check the connection and try again.'
  )
}

export async function runSleepWorktrees(
  worktreeIds: readonly string[]
): Promise<WorkspaceSleepResult[]> {
  const { errors, results, vmStillRunningIds } = await sleepWorktreesReportingFailures(
    worktreeIds,
    { markChatsAsleep: true }
  )
  toastSleepFailures(new Set(worktreeIds).size, errors, vmStillRunningIds.length > 0)
  return results
}

/** A phone or CLI's sleep that did not fully succeed: the same toast as the window's own Sleep. */
export function toastWorkspaceSleepOutcome(outcome: WorkspaceSleepOutcome): void {
  const errors = outcomeErrors(outcome)
  toastSleepFailures(1, errors, outcome.vmSuspendFailure !== undefined)
}

function outcomeErrors(outcome: WorkspaceSleepOutcome): string[] {
  if (outcome.failure !== undefined) {
    return [describeSleepFailure(new Error(outcome.failure))]
  }
  return outcome.chatFailed ? [describeChatStopFailure()] : []
}

function toastSleepFailures(
  workspaceCount: number,
  errors: readonly string[],
  vmStillRunning: boolean
): void {
  if (vmStillRunning) {
    toast.warning(describeVmSuspendFailure())
  }
  if (errors.length > 0) {
    // Why: callers are fire-and-forget; surface actionable teardown failures after restoring retryable UI state.
    toast.error(
      workspaceCount === 1
        ? translate(
            'auto.components.sidebar.sleep.worktree.flow.8bc3fc0671',
            'Failed to sleep workspace'
          )
        : translate(
            'auto.components.sidebar.sleep.worktree.flow.c460fecc4a',
            'Failed to sleep some workspaces'
          ),
      {
        description: errors.join('\n')
      }
    )
  }
}

export type WorktreeSleepOutcome = {
  /** Every workspace not verifiably slept, including one whose chat stop went unconfirmed. */
  failedWorktreeIds: string[]
  errors: string[]
  /** Slept, but the VM suspend failed: the workspace is asleep and its machine still runs. */
  vmStillRunningIds: string[]
  results: WorkspaceSleepResult[]
}

export type SleepWorktreeRequest =
  | string
  | {
      worktreeId: string
      hostId?: ExecutionHostId
    }

export function sleepWorktreeFailureKey(worktreeId: string, hostId?: ExecutionHostId): string {
  return hostId ? `${hostId}|${worktreeId}` : worktreeId
}

/** The sleep without the toast, for callers that report failures themselves. */
export async function sleepWorktreesReportingFailures(
  requestedWorktrees: readonly SleepWorktreeRequest[],
  // Why: only the user's Sleep hides its chats; a project move pauses through this core too.
  options: { markChatsAsleep?: boolean } = {}
): Promise<WorktreeSleepOutcome> {
  // Unqualified host twins share one ID and sleep once; host-qualified requests dedupe per host.
  const seen = new Set<string>()
  const requests: { worktreeId: string; hostId?: ExecutionHostId; key: string }[] = []
  for (const item of requestedWorktrees) {
    const normalized = typeof item === 'string' ? { worktreeId: item } : item
    const key = sleepWorktreeFailureKey(normalized.worktreeId, normalized.hostId)
    if (seen.has(key)) {
      continue
    }
    seen.add(key)
    requests.push({ ...normalized, key })
  }
  if (requests.length === 0) {
    return { failedWorktreeIds: [], errors: [], vmStillRunningIds: [], results: [] }
  }
  const state = useAppStore.getState()
  const errors: string[] = []
  const failedWorktreeIds = new Set<string>()
  const targetGroupsByKey = new Map<string, { target: WorkspaceSleepTarget; keys: string[] }>()
  for (const { worktreeId, hostId, key } of requests) {
    const target = workspaceSleepTarget(state, worktreeId, hostId)
    if ('refused' in target) {
      // The window cannot name the host that runs these terminals; nothing is asked to stop.
      failedWorktreeIds.add(key)
      errors.push(describeSleepFailure(target.refused))
      continue
    }
    const targetKey = workspaceSleepTargetKey(target)
    const existing = targetGroupsByKey.get(targetKey)
    if (existing) {
      existing.keys.push(key)
      existing.target = {
        ...existing.target,
        chatHosts: mergeWorkspaceSleepChatHosts(existing.target.chatHosts, target.chatHosts)
      }
    } else {
      targetGroupsByKey.set(targetKey, {
        target: {
          ...target,
          chatHosts: mergeWorkspaceSleepChatHosts(target.chatHosts, [])
        },
        keys: [key]
      })
    }
  }
  const targetGroups = [...targetGroupsByKey.values()]
  const targets = targetGroups.map((group) => group.target)
  const outcomes =
    targets.length > 0
      ? await window.api.worktrees
          .sleep({ targets, markChatsAsleep: options.markChatsAsleep === true })
          .catch((error: unknown): WorkspaceSleepOutcome[] =>
            targets.map(({ worktreeId }) => ({
              worktreeId,
              failure: error instanceof Error ? error.message : String(error),
              chatFailed: false,
              receipts: []
            }))
          )
      : []
  const results: WorkspaceSleepResult[] = []
  const vmStillRunningIds: string[] = []
  for (let index = 0; index < outcomes.length; index += 1) {
    const outcome = outcomes[index]
    const keys = targetGroups[index]?.keys ?? [outcome.worktreeId]
    if (outcome.failure !== undefined) {
      console.error('[sleep-worktree] sleep failed', outcome)
      for (const key of keys) {
        failedWorktreeIds.add(key)
      }
    }
    if (outcome.chatFailed) {
      for (const key of keys) {
        failedWorktreeIds.add(key)
      }
    }
    errors.push(...outcomeErrors(outcome))
    if (outcome.vmSuspendFailure !== undefined) {
      console.error('[sleep-worktree] VM suspend failed', outcome)
      vmStillRunningIds.push(outcome.worktreeId)
    }
    const completed = outcome.failure === undefined && !outcome.chatFailed
    results.push(
      ...outcome.receipts.map((receipt) => ({
        workspaceId: outcome.worktreeId,
        ...receipt,
        completed
      }))
    )
  }
  return {
    failedWorktreeIds: [...failedWorktreeIds],
    errors: [...new Set(errors)],
    vmStillRunningIds,
    results
  }
}
