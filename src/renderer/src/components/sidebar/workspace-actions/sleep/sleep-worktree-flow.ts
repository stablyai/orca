import { toast } from 'sonner'
import { useAppStore } from '@/store'
import { translate } from '@/i18n/i18n'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import type {
  WorkspaceSleepHost,
  WorkspaceSleepOutcome
} from '../../../../../../shared/workspace/lifecycle/workspace-sleep'
import { errorMessage } from '../../../../../../shared/errors/error-message'
import { appStoreActions } from '@/store/actions'
import {
  copiesBeyond,
  planWorkspaceSleep,
  selectedCopies,
  type SleepCopy,
  type SleepSelection,
  type WorkspaceSleepPlan
} from './workspace-sleep-target'

/** One per host asked to stop the workspace's chats. */
type WorkspaceSleepResult = {
  workspaceId: string
  executionHostId: ExecutionHostId
  stoppedSessionIds: string[]
  /** The whole workspace slept and is still asleep. */
  completed: boolean
}

function describeSleepFailure(error: unknown): string {
  const detail = errorMessage(error)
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

/** Names the hosts: a workspace's rows share one status, which cannot show that only some run. */
function describeUnstoppedCopies(hosts: readonly WorkspaceSleepHost[]): string {
  const names = hosts.map((host) =>
    selectExecutionHostDisplayLabel(
      useAppStore.getState(),
      host.kind === 'environment'
        ? toRuntimeExecutionHostId(host.environmentId)
        : (host.hostId ?? LOCAL_EXECUTION_HOST_ID)
    )
  )
  return translate(
    'auto.components.sidebar.sleep.worktree.flow.copy.running',
    'The workspace may still be running on {{hosts}}.',
    { hosts: [...new Set(names)].join(', ') }
  )
}

function describeChatStopFailure(): string {
  return translate(
    'auto.components.sidebar.sleep.worktree.flow.chat.partial',
    'The host could not confirm the chat stopped. Other panels may have closed; check the connection and try again.'
  )
}

/** Sleep now, or ask first when copies the user did not select sleep too. Only copies the user
 *  agreed to are stopped: one that appeared or was replaced since is asked about, never stopped unseen. */
export function sleepWorktrees(
  selections: readonly SleepSelection[],
  confirmed?: readonly SleepCopy[]
): void {
  const selected = selectedCopies(selections)
  const plan = planWorkspaceSleep(useAppStore.getState(), selected, confirmed !== undefined)
  const unconfirmed = copiesBeyond(plan, confirmed ?? selected)
  if (unconfirmed.length > 0) {
    const asked = [...copiesBeyond(plan, selected), ...unconfirmed]
    appStoreActions.openModal('confirm-sleep-twin', {
      hostIds: [...new Set(asked.map(({ hostId }) => hostId))].sort(),
      onConfirm: () => sleepWorktrees(selections, plan.copies)
    })
    return
  }
  void runWorkspaceSleepPlan(plan)
}

async function runWorkspaceSleepPlan(plan: WorkspaceSleepPlan): Promise<WorkspaceSleepResult[]> {
  const { errors, results, vmStillRunningIds, unstoppedHosts } = await sleepReportingFailures(plan)
  toastSleepFailures(
    plan.targets.length + plan.refusals.length,
    errors,
    vmStillRunningIds.length > 0
  )
  if (unstoppedHosts.length > 0) {
    toast.warning(describeUnstoppedCopies(unstoppedHosts))
  }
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

type WorktreeSleepOutcome = {
  /** Every workspace not verifiably slept, including one whose chat stop went unconfirmed. */
  failedWorktreeIds: string[]
  errors: string[]
  /** Slept, but the VM suspend failed: the workspace is asleep and its machine still runs. */
  vmStillRunningIds: string[]
  /** Of the workspaces that slept, the hosts whose copy may still run. */
  unstoppedHosts: WorkspaceSleepHost[]
  results: WorkspaceSleepResult[]
}

/** The sleep without the toast. */
async function sleepReportingFailures({
  targets,
  refusals
}: WorkspaceSleepPlan): Promise<WorktreeSleepOutcome> {
  // The window cannot name the host that runs a refused one's terminals; nothing is asked to stop.
  const errors = refusals.map(({ refused }) => describeSleepFailure(refused))
  const failedWorktreeIds = new Set(refusals.map(({ worktreeId }) => worktreeId))
  const outcomes =
    targets.length > 0
      ? await window.api.worktrees
          .sleep({ targets, markChatsAsleep: true })
          .catch((error: unknown): WorkspaceSleepOutcome[] =>
            targets.map(({ worktreeId }) => ({
              worktreeId,
              failure: errorMessage(error),
              chatFailed: false,
              receipts: []
            }))
          )
      : []
  const results: WorkspaceSleepResult[] = []
  const vmStillRunningIds: string[] = []
  for (const outcome of outcomes) {
    if (outcome.failure !== undefined) {
      console.error('[sleep-worktree] sleep failed', outcome)
      failedWorktreeIds.add(outcome.worktreeId)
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
    failedWorktreeIds: [
      ...new Set([
        ...failedWorktreeIds,
        ...outcomes.flatMap((outcome) => (outcome.chatFailed ? [outcome.worktreeId] : []))
      ])
    ],
    errors: [...new Set(errors)],
    vmStillRunningIds,
    unstoppedHosts: outcomes.flatMap((outcome) => outcome.unstoppedHosts ?? []),
    results
  }
}
