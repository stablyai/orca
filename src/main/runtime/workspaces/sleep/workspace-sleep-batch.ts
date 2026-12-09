import type {
  WorkspaceSleepOutcome,
  WorkspaceSleepRequest
} from '../../../../shared/workspace/lifecycle/workspace-sleep'
import { errorMessage } from '../../../../shared/errors/error-message'
import type { WorkspaceChatStopAdmission } from '../../../native-chat/agent-session-wire/termination/structured-agent-session-workspace-sleep'
import { WORKSPACE_DELETED_ERROR } from '../lifecycle/workspace-lifecycle-command'
import type { RemoteWorkspaceCall } from './remote-workspace-terminal-sleep'
import type { WorkspaceSleepDeps, WorkspaceSleepQueue } from './workspace-sleep-execution'
import type { WorkspaceSleepPlatform } from './workspace-sleep-platform'

export function environmentSleepCall(
  platform: WorkspaceSleepPlatform | null,
  environmentId: string
): RemoteWorkspaceCall {
  return async (method, params, timeoutMs) => {
    if (!platform) {
      throw Object.assign(new Error('This host has no paired servers.'), {
        code: 'runtime_environment_unavailable'
      })
    }
    const response = await platform.callEnvironment(environmentId, method, params, timeoutMs)
    if (response.ok) {
      return response.result
    }
    throw Object.assign(new Error(response.error.message), { code: response.error.code })
  }
}

export function needsWorkspaceSleepToast(outcome: WorkspaceSleepOutcome): boolean {
  return (
    (outcome.failure !== undefined && outcome.failure !== WORKSPACE_DELETED_ERROR) ||
    outcome.chatFailed ||
    outcome.vmSuspendFailure !== undefined
  )
}

/** Queue each workspace separately; cancelled/refused/paused targets must release the batch VM wait.
 *  With a lifecycle queue, each target takes its place before this returns, so a later wake or
 *  reopen of it stays later; a key still being looked up holds its place for a bounded wait. */
export async function sleepWorkspaces(
  deps: WorkspaceSleepDeps,
  queue: WorkspaceSleepQueue,
  request: WorkspaceSleepRequest,
  admit?: WorkspaceChatStopAdmission,
  admitWorkspace?: () => string | null
): Promise<WorkspaceSleepOutcome[]> {
  // Why unique: both copies of a twin share one id, and sleeping it sleeps the whole workspace.
  const targets = [
    ...new Map(request.targets.map((target) => [target.worktreeId, target])).values()
  ]
  const releases: (() => void)[] = []
  const settled = targets.map(() => new Promise<void>((resolve) => releases.push(resolve)))
  const batchChatsSettled = Promise.all(settled)
  const load: { failure?: { error: unknown } } = {}
  const outcomes = await Promise.all(
    targets.map(async (target, index) => {
      const chatsSettled = releases[index]
      // From the request, not the run: an open while this sleep waits its turn still keeps the VM up.
      const reopened = deps.watchReopen(target.worktreeId)
      if (queue.paused(target)) {
        chatsSettled()
      }
      try {
        const { unverifiable: _unverifiable, ...outcome } = await queue.submit(target, {
          kind: 'sleep',
          run: async () => {
            // Loaded on its turn, off startup; the queue already holds this sleep's place.
            const { sleepWorkspace } = await import('./workspace-sleep-execution').catch(
              (error: unknown) => {
                load.failure ??= { error }
                throw error
              }
            )
            return sleepWorkspace(
              deps,
              target,
              request.markChatsAsleep === true,
              {
                chatsSettled,
                batchChatsSettled
              },
              reopened,
              request.projectMovePauseId,
              admit,
              admitWorkspace
            )
          },
          outcome: (attempt) => (attempt.unverifiable ? 'unverifiable' : 'settled')
        })
        return outcome
      } catch (error) {
        chatsSettled()
        return {
          worktreeId: target.worktreeId,
          failure: errorMessage(error),
          chatFailed: false,
          receipts: []
        }
      }
    })
  )
  // Nothing ran, so no target can be read as not applicable: reject once every queue moved on.
  if (load.failure) {
    throw load.failure.error
  }
  return outcomes
}
