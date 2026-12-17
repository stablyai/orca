import type {
  WorkspaceSleepOutcome,
  WorkspaceSleepRequest
} from '../../../../shared/workspace/lifecycle/workspace-sleep'
import { errorMessage } from '../../../../shared/errors/error-message'
import type { WorkspaceChatStopAdmission } from '../../../native-chat/agent-session-wire/termination/structured-agent-session-workspace-sleep'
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
  const releases: (() => void)[] = []
  const settled = targets.map(() => new Promise<void>((resolve) => releases.push(resolve)))
  const batchChatsSettled = Promise.all(settled)
  const load: { failure?: { error: unknown } } = {}
  const outcomes = await Promise.all(
    targets.map(async (target, index) => {
      const chatsSettled = releases[index]
      // From the request, not the run: an open while this sleep waits its turn still keeps the VM up.
      const reopened = deps.watchReopen(target.worktreeId)
      // Forced hostGone retries still run past a sleep pause; keep the chat barrier until then.
      if (queue.paused(target) && request.hostGone !== true) {
        chatsSettled()
      }
      // Delete/close pauses block hostGone; refuse so independent batch peers can settle.
      if (request.hostGone === true && queue.blocksHostGone(target)) {
        chatsSettled()
        return {
          worktreeId: target.worktreeId,
          failure: 'workspace_lifecycle_paused',
          chatFailed: false,
          receipts: []
        }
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
                batchChatsSettled
              },
              reopened,
              request.projectMovePauseId,
              admit,
              request.hostGone === true
            )
          },
          // A settled hostGone sleep still reports unverifiable for UI; do not re-pause the queue.
          outcome: (attempt) =>
            attempt.unverifiable && attempt.failure !== undefined ? 'unverifiable' : 'settled'
        })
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
