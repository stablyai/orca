import type {
  WorkspaceSleepOutcome,
  WorkspaceSleepRequest
} from '../../../../shared/workspace/lifecycle/workspace-sleep'
import { errorMessage } from '../../../../shared/errors/error-message'
import type { WorkspaceChatStopAdmission } from '../../../native-chat/agent-session-wire/termination/structured-agent-session-workspace-sleep'
import type { LifecycleCommand } from '../lifecycle/workspace-lifecycle-command'
import type {
  WorkspaceSleepAttempt,
  WorkspaceSleepDeps,
  WorkspaceSleepQueue
} from './workspace-sleep-execution'

// Several tries at a silent terminal service (OBSERVE_RETRY_MS), which pauses a workspace's queue.
const MOVE_TURN_WAIT_MS = 20_000

/** A project move waits a bounded time for its turn; a turn that comes later stops nothing. */
async function submitWithinTurnWait(
  submit: (command: LifecycleCommand<WorkspaceSleepAttempt>) => Promise<WorkspaceSleepAttempt>,
  command: LifecycleCommand<WorkspaceSleepAttempt>
): Promise<WorkspaceSleepAttempt> {
  const missed = new Error('workspace_sleep_turn_timeout')
  let expired = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const expiry = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      expired = true
      reject(missed)
    }, MOVE_TURN_WAIT_MS)
  })
  const run = async (): Promise<WorkspaceSleepAttempt> => {
    clearTimeout(timer)
    if (expired) {
      throw missed
    }
    return command.run()
  }
  try {
    return await Promise.race([submit({ ...command, run }), expiry])
  } finally {
    clearTimeout(timer)
  }
}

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
  const refusedEnvironmentIds = new Set<string>()
  const markHostRefused = (
    host: WorkspaceSleepRequest['targets'][number]['terminalHost']
  ): void => {
    if (host.kind === 'environment') {
      refusedEnvironmentIds.add(host.environmentId)
    }
  }
  const isHostRefused = (host: WorkspaceSleepRequest['targets'][number]['terminalHost']): boolean =>
    host.kind === 'environment' && refusedEnvironmentIds.has(host.environmentId)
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
        const command: LifecycleCommand<WorkspaceSleepAttempt> = {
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
                batchChatsSettled,
                markHostRefused,
                isHostRefused
              },
              reopened,
              request.projectMovePauseId,
              admit
            )
          },
          outcome: (attempt) => (attempt.unverifiable ? 'unverifiable' : 'settled')
        }
        const submit = (queued: typeof command): Promise<WorkspaceSleepAttempt> =>
          queue.submit(target, queued)
        const { unverifiable: _unverifiable, ...outcome } = await (request.projectMovePauseId
          ? submitWithinTurnWait(submit, command)
          : submit(command))
        return outcome
      } catch (error) {
        markHostRefused(target.terminalHost)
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
