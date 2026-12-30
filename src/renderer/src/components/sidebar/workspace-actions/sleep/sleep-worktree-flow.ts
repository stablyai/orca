import { toast } from 'sonner'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { workspacePublishingHosts } from '@/store/slices/worktrees/teardown/purge/host-twin-purge-scopes'
import { hasWorktreeSleepIntent } from '@/lib/workspace/sleep/worktree-sleep-intent'
import { chatPaneKey } from '#shared/agent-session/view/chat-pane-address'
import { hasSleepableWorkspaceActivity } from '@/components/sidebar/workspace-actions/context-menu/workspace-lineage-menu-actions'
import { translate } from '@/i18n/i18n'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import {
  TERMINAL_HISTORY_NOT_WRITTEN,
  type WorkspaceSleepOutcome,
  type WorkspaceSleepTarget
} from '#shared/workspace/lifecycle/workspace-sleep'
import { errorMessage } from '#shared/errors/error-message'
import { workspaceSleepTarget } from './workspace-sleep-target'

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
  if (detail.includes(TERMINAL_HISTORY_NOT_WRITTEN)) {
    return translate(
      'auto.components.sidebar.sleep.worktree.flow.output.unsaved',
      "Some terminal output couldn't be saved to disk, so the workspace was kept open. Make sure the disk has free space and Orca can access its data folder, then try again."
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

// A delayed retry must not stop a new session or extend the original approval to another host.
function retryScope(state: AppState, target: WorkspaceSleepTarget): string | undefined {
  const id = target.worktreeId
  const row = state.getKnownWorktreeById(id)
  const hosts = workspacePublishingHosts(state, id)
  if (!row?.instanceId || hosts.length !== 1 || !hasSleepableWorkspaceActivity(id, state)) {
    return undefined
  }
  return JSON.stringify([
    target,
    hosts,
    row.instanceId,
    row.hostId,
    row.runtimeOwnerEnvironmentId,
    state.tabsByWorktree[id]?.map((tab) => [tab.id, tab.ptyId, state.ptyIdsByTabId[tab.id]]),
    state.unifiedTabsByWorktree[id]
      ?.filter((tab) => tab.contentType === 'agent-session')
      .map((tab) => [
        tab.id,
        tab.entityId,
        tab.executionHostId,
        state.agentStatusByPaneKey.get(chatPaneKey(tab.entityId))?.turnStartedAt
      ]),
    state.browserTabsByWorktree[id]?.map((tab) => [
      tab.id,
      state.browserPagesByWorkspace[tab.id]?.map((page) => page.id)
    ])
  ])
}

function retrySleepAction(scopes: Map<string, string>, failedIds: string[]) {
  const retryable = failedIds.filter((id) => scopes.has(id))
  if (!retryable.length) {
    return undefined
  }
  let used = false
  return {
    label: translate(
      'auto.components.sidebar.sleep.worktree.flow.retryFailed',
      'Retry failed ({{number}})',
      { number: retryable.length }
    ),
    onClick: () => {
      if (used) {
        return
      }
      used = true
      const state = useAppStore.getState()
      const unchanged = retryable.filter((id) => {
        const target = workspaceSleepTarget(state, id)
        return (
          !('refused' in target) &&
          !hasWorktreeSleepIntent(id) &&
          retryScope(state, target) === scopes.get(id)
        )
      })
      if (unchanged.length !== retryable.length) {
        toast.info(
          translate(
            'auto.components.sidebar.sleep.worktree.flow.retrySkipped',
            'Skipped workspaces that changed. Select them again to retry.'
          )
        )
      }
      if (unchanged.length) {
        void runSleepWorktrees(unchanged)
      }
    }
  }
}

/** A phone or CLI's sleep that did not fully succeed: the same toast as the window's own Sleep. */
export function toastWorkspaceSleepOutcome(outcome: WorkspaceSleepOutcome): void {
  const failure = outcomeError(outcome)
  if (outcome.vmSuspendFailure !== undefined) {
    toast.warning(describeVmSuspendFailure())
  }
  if (failure) {
    toastSingleFailure(failure)
  }
}

function outcomeError(outcome: WorkspaceSleepOutcome): string | undefined {
  if (outcome.failure !== undefined) {
    return describeSleepFailure(new Error(outcome.failure))
  }
  return outcome.chatFailed ? describeChatStopFailure() : undefined
}

function toastSingleFailure(description: string): void {
  toast.error(
    translate(
      'auto.components.sidebar.sleep.worktree.flow.8bc3fc0671',
      'Failed to sleep workspace'
    ),
    { description }
  )
}

function toastSleepFailures(
  names: Map<string, string>,
  failures: Map<string, string>,
  vmStillRunningIds: string[],
  scopes: Map<string, string>
): void {
  if (vmStillRunningIds.length) {
    toast.warning(describeVmSuspendFailure(), {
      description: vmStillRunningIds.map((id) => names.get(id)).join(', ') || undefined
    })
  }
  if (!failures.size) {
    return
  }
  if (names.size === 0) {
    toastSingleFailure([...failures.values()][0])
    return
  }
  const byReason = new Map<string, string[]>()
  for (const [id, reason] of failures) {
    const group = byReason.get(reason) ?? []
    group.push(names.get(id) ?? '')
    byReason.set(reason, group)
  }
  const details = [...byReason].map(([reason, labels]) => [labels.join(', '), reason].join('\n'))
  const title = translate(
    'auto.components.sidebar.sleep.worktree.flow.c460fecc4a',
    'Failed to sleep some workspaces'
  )
  toast.error(`${title} (${failures.size}/${names.size})`, {
    description: details.join('\n\n'),
    classNames: { description: 'whitespace-pre-line max-h-40 overflow-y-auto wrap-anywhere' },
    action: retrySleepAction(scopes, [...failures.keys()])
  })
}

export async function runSleepWorktrees(
  requestedWorktreeIds: readonly string[]
): Promise<WorkspaceSleepResult[]> {
  // Host twins share one ID and must sleep only once.
  const worktreeIds = [...new Set(requestedWorktreeIds)]
  const state = useAppStore.getState()
  const names = new Map<string, string>()
  const scopes = new Map<string, string>()
  const failures = new Map<string, string>()
  const targets = worktreeIds.flatMap((worktreeId, index) => {
    const target = workspaceSleepTarget(state, worktreeId)
    if (worktreeIds.length > 1) {
      const name = state.getKnownWorktreeById(worktreeId)?.displayName.trim()
      names.set(worktreeId, name || `#${index + 1}`)
      const scope = 'refused' in target ? undefined : retryScope(state, target)
      if (scope) {
        scopes.set(worktreeId, scope)
      }
    }
    if ('refused' in target) {
      failures.set(worktreeId, describeSleepFailure(target.refused))
      return []
    }
    return [target]
  })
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
    }
    const failure = outcomeError(outcome)
    if (failure) {
      failures.set(outcome.worktreeId, failure)
    }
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
  toastSleepFailures(names, failures, vmStillRunningIds, scopes)
  return results
}
