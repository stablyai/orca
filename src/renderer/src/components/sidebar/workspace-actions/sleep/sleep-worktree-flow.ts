import { toast } from 'sonner'
import { useAppStore } from '@/store'
import { translate } from '@/i18n/i18n'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type {
  WorkspaceSleepOutcome,
  WorkspaceSleepTarget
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
  const { errors, results, vmStillRunningIds, hostGoneRetryTargets } =
    await sleepWorktreesReportingFailures(worktreeIds, { markChatsAsleep: true })
  toastSleepFailures(new Set(worktreeIds).size, errors, vmStillRunningIds.length > 0, {
    hostGoneRetryTargets
  })
  return results
}

/** A phone or CLI's sleep that did not fully succeed: the same toast as the window's own Sleep. */
export function toastWorkspaceSleepOutcome(outcome: WorkspaceSleepOutcome): void {
  const errors = outcomeErrors(outcome)
  // Phone/CLI sleeps target self; preserve that owner for Sleep anyway consent.
  const hostGoneRetryTargets: WorkspaceSleepTarget[] =
    outcome.failure !== undefined && outcome.unverifiable === true
      ? [
          {
            worktreeId: outcome.worktreeId,
            terminalHost: { kind: 'self' },
            chatHosts: [{ kind: 'self' }],
            ...(outcome.expectedVmId !== undefined ? { expectedVmId: outcome.expectedVmId } : {})
          }
        ]
      : []
  toastSleepFailures(1, errors, outcome.vmSuspendFailure !== undefined, {
    hostGoneRetryTargets
  })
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
  vmStillRunning: boolean,
  options: { hostGoneRetryTargets?: readonly WorkspaceSleepTarget[] } = {}
): void {
  if (vmStillRunning) {
    toast.warning(describeVmSuspendFailure())
  }
  if (errors.length > 0) {
    const hostGoneRetryTargets = dedupeSleepTargets(options.hostGoneRetryTargets ?? [])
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
        description: errors.join('\n'),
        ...(hostGoneRetryTargets.length > 0
          ? {
              action: {
                label: translate(
                  'auto.components.sidebar.sleep.worktree.flow.host.gone.retry',
                  'Sleep anyway'
                ),
                onClick: () => {
                  void runSleepWorktreesHostGone(hostGoneRetryTargets)
                }
              }
            }
          : {})
      }
    )
  }
}

/** Retry after lost-contact: suspend the recipe VM even though the terminal stop was unverifiable. */
async function runSleepWorktreesHostGone(targets: readonly WorkspaceSleepTarget[]): Promise<void> {
  const { errors, results, vmStillRunningIds } = await sleepWorktreesReportingFailures(
    targets.map((target) => target.worktreeId),
    {
      markChatsAsleep: true,
      hostGone: true,
      // Consent attaches to the owner that failed, not a later re-resolved twin.
      preservedTargets: targets
    }
  )
  toastSleepFailures(
    new Set(targets.map((target) => target.worktreeId)).size,
    errors,
    vmStillRunningIds.length > 0
  )
  void results
}

function dedupeSleepTargets(targets: readonly WorkspaceSleepTarget[]): WorkspaceSleepTarget[] {
  return [...new Map(targets.map((target) => [target.worktreeId, target])).values()]
}

function sameSleepHost(
  left: WorkspaceSleepTarget['terminalHost'],
  right: WorkspaceSleepTarget['terminalHost']
): boolean {
  if (left.kind === 'self' || right.kind === 'self') {
    return left.kind === 'self' && right.kind === 'self'
  }
  return left.environmentId === right.environmentId
}

function sleepHostKey(host: WorkspaceSleepTarget['terminalHost']): string {
  return host.kind === 'self' ? 'self' : `environment:${host.environmentId}`
}

function sameChatHosts(
  left: readonly WorkspaceSleepTarget['chatHosts'][number][],
  right: readonly WorkspaceSleepTarget['chatHosts'][number][]
): boolean {
  if (left.length !== right.length) {
    return false
  }
  const keys = new Set(left.map(sleepHostKey))
  return right.every((host) => keys.has(sleepHostKey(host)))
}

export type WorktreeSleepOutcome = {
  /** Every workspace not verifiably slept, including one whose chat stop went unconfirmed. */
  failedWorktreeIds: string[]
  errors: string[]
  /** Slept, but the VM suspend failed: the workspace is asleep and its machine still runs. */
  vmStillRunningIds: string[]
  /** Failures where the host never answered; toast may offer Sleep anyway (#71641). */
  hostGoneRetryIds: string[]
  /** Same failures with the terminal owner the operator consented to waive. */
  hostGoneRetryTargets: WorkspaceSleepTarget[]
  results: WorkspaceSleepResult[]
}

/** The sleep without the toast, for callers that report failures themselves. */
export async function sleepWorktreesReportingFailures(
  requestedWorktreeIds: readonly string[],
  // Why: only the user's Sleep hides its chats; a project move pauses through this core too.
  options: {
    markChatsAsleep?: boolean
    hostGone?: boolean
    /** Sleep anyway must reuse the failed owner, not a later re-resolution. */
    preservedTargets?: readonly WorkspaceSleepTarget[]
  } = {}
): Promise<WorktreeSleepOutcome> {
  // Host twins share one ID and must sleep only once.
  const worktreeIds = [...new Set(requestedWorktreeIds)]
  if (worktreeIds.length === 0) {
    return {
      failedWorktreeIds: [],
      errors: [],
      vmStillRunningIds: [],
      hostGoneRetryIds: [],
      hostGoneRetryTargets: [],
      results: []
    }
  }
  const state = useAppStore.getState()
  const errors: string[] = []
  const failedWorktreeIds = new Set<string>()
  const hostGoneRetryTargets: WorkspaceSleepTarget[] = []
  const preservedById = new Map(
    (options.preservedTargets ?? []).map((target) => [target.worktreeId, target])
  )
  const targets = worktreeIds.flatMap((worktreeId) => {
    const preserved = preservedById.get(worktreeId)
    if (preserved) {
      const current = workspaceSleepTarget(state, worktreeId)
      // Terminal/chat owners changed: require a fresh Sleep, not the prior consent.
      if (
        'refused' in current ||
        !sameSleepHost(current.terminalHost, preserved.terminalHost) ||
        !sameChatHosts(current.chatHosts, preserved.chatHosts)
      ) {
        failedWorktreeIds.add(worktreeId)
        errors.push(
          describeSleepFailure('refused' in current ? current.refused : 'ambiguous_terminal_owner')
        )
        return []
      }
      return [preserved]
    }
    const target = workspaceSleepTarget(state, worktreeId)
    if ('refused' in target) {
      // The window cannot name the host that runs these terminals; nothing is asked to stop.
      failedWorktreeIds.add(worktreeId)
      errors.push(describeSleepFailure(target.refused))
      return []
    }
    return [target]
  })
  const outcomes =
    targets.length > 0
      ? await window.api.worktrees
          .sleep({
            targets,
            markChatsAsleep: options.markChatsAsleep === true,
            hostGone: options.hostGone === true
          })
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
  const targetsById = new Map(targets.map((target) => [target.worktreeId, target]))
  for (const outcome of outcomes) {
    if (outcome.failure !== undefined) {
      console.error('[sleep-worktree] sleep failed', outcome)
      failedWorktreeIds.add(outcome.worktreeId)
      const failedTarget = targetsById.get(outcome.worktreeId)
      if (
        outcome.unverifiable === true &&
        options.hostGone !== true &&
        failedTarget !== undefined
      ) {
        // Consent attaches to the VM bound at this failure, not a successor bound since.
        hostGoneRetryTargets.push({
          ...failedTarget,
          ...(outcome.expectedVmId !== undefined ? { expectedVmId: outcome.expectedVmId } : {})
        })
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
  const uniqueRetryTargets = dedupeSleepTargets(hostGoneRetryTargets)
  return {
    failedWorktreeIds: [
      ...new Set([
        ...failedWorktreeIds,
        ...outcomes.flatMap((outcome) => (outcome.chatFailed ? [outcome.worktreeId] : []))
      ])
    ],
    errors: [...new Set(errors)],
    vmStillRunningIds,
    hostGoneRetryIds: uniqueRetryTargets.map((target) => target.worktreeId),
    hostGoneRetryTargets: uniqueRetryTargets,
    results
  }
}
