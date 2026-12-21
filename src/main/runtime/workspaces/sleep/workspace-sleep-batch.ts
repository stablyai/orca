import type {
  WorkspaceSleepOutcome,
  WorkspaceSleepRequest
} from '../../../../shared/workspace/lifecycle/workspace-sleep'
import { errorMessage } from '../../../../shared/errors/error-message'
import type { WorkspaceChatStopAdmission } from '../../../native-chat/agent-session-wire/termination/structured-agent-session-workspace-sleep'
import { WORKSPACE_LIFECYCLE_PAUSED_ERROR } from '../lifecycle/workspace-lifecycle-command'
import { SUPERSEDED_BY_HOST_GONE_SLEEP_ERROR } from '../lifecycle/workspace-lifecycle-queue-cancel'
import type { WorkspaceSleepDeps, WorkspaceSleepQueue } from './workspace-sleep-execution'

/** Queue each workspace separately; cancelled/refused/paused targets must release the batch VM wait.
 *  With a lifecycle queue, each target takes its place before this returns, so a later wake or
 *  reopen of it stays later; a key still being looked up holds its place for a bounded wait. */
export async function sleepWorkspaces(
  deps: WorkspaceSleepDeps,
  queue: WorkspaceSleepQueue,
  request: WorkspaceSleepRequest,
  admit?: WorkspaceChatStopAdmission
): Promise<WorkspaceSleepOutcome[]> {
  // Why unique: both copies of a twin share one id, and sleeping it sleeps the whole workspace.
  const targets = [
    ...new Map(request.targets.map((target) => [target.worktreeId, target])).values()
  ]
  const releases: ((canSuspend: boolean) => void)[] = []
  const settled = targets.map(() => new Promise<boolean>((resolve) => releases.push(resolve)))
  const batchCanSuspend = Promise.all(settled).then((results) => results.every(Boolean))
  const load: { failure?: { error: unknown } } = {}
  const outcomes = await Promise.all(
    targets.map(async (target, index) => {
      const release = releases[index]
      const chatsSettled = () => release(true)
      // From the request, not the run: an open while this sleep waits its turn still keeps the VM up.
      const reopened = deps.watchReopen(target.worktreeId)
      // Forced hostGone retries still run past a sleep pause; keep the chat barrier until then.
      if (queue.paused(target) && request.hostGone !== true) {
        chatsSettled()
      }
      try {
        return await queue.submit(target, {
          kind: 'sleep',
          // hostGone retries must not wait on fresh liveness that already failed.
          ...(request.hostGone === true ? { force: true } : {}),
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
                batchCanSuspend
              },
              reopened,
              request.projectMovePauseId,
              admit,
              request.hostGone === true
            )
          },
          outcome: (attempt) =>
            attempt.unverifiable && (request.hostGone !== true || attempt.failure !== undefined)
              ? 'unverifiable'
              : 'settled'
        })
      } catch (error) {
        const failure = errorMessage(error)
        // A close/delete fence or a superseding forced Sleep leaves this target's terminals
        // unverified on a potentially shared VM, so the batch must not suspend.
        release(
          failure !== WORKSPACE_LIFECYCLE_PAUSED_ERROR &&
            failure !== SUPERSEDED_BY_HOST_GONE_SLEEP_ERROR
        )
        return {
          worktreeId: target.worktreeId,
          failure,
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
