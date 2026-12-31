import type {
  WorkspaceSleepOutcome,
  WorkspaceSleepRequest,
  WorkspaceSleepHost,
  WorkspaceSleepTarget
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

// The queue key alone doesn't identify all the chat owners in a sleep request.
function sleepScope(target: WorkspaceSleepTarget) {
  const key = (host: WorkspaceSleepHost) =>
    host.kind === 'self' ? 'self' : `environment:${host.environmentId}`
  return JSON.stringify([key(target.terminalHost), ...new Set(target.chatHosts.map(key).sort())])
}

function recoveryVmId(deps: WorkspaceSleepDeps, target: WorkspaceSleepTarget): string {
  const vm = deps.readVm(target.worktreeId)
  if (!vm?.id || !deps.suspendVm) {
    throw new Error('host_gone_requires_recipe_vm')
  }
  const host = target.terminalHost
  if (vm.runtimeEnvironmentId !== (host.kind === 'environment' ? host.environmentId : undefined)) {
    throw new Error('workspace_vm_changed')
  }
  return vm.id
}

// A failed snapshot must never disable ordinary stop attempts or authorize a later bypass.
function optionalVmId(deps: WorkspaceSleepDeps, target: WorkspaceSleepTarget): string | undefined {
  try {
    const vm = deps.readVm(target.worktreeId)
    const host = target.terminalHost
    return vm?.runtimeEnvironmentId ===
      (host.kind === 'environment' ? host.environmentId : undefined)
      ? vm?.id
      : undefined
  } catch {
    return undefined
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
  const load: { failure?: { error: unknown } } = {}
  const hostGone = request.hostGone === true
  if (
    hostGone &&
    (request.targets.length !== 1 || request.projectMovePauseId !== undefined || admit)
  ) {
    throw new Error('host_gone_requires_one_workspace')
  }
  const vmId = hostGone ? recoveryVmId(deps, targets[0]) : undefined
  // Ordinary sleep takes priority from request time. Recovery must first be admitted
  // against any paused VM, otherwise an old hold could cancel a replacement VM's open.
  if (!hostGone) {
    for (const target of targets) {
      deps.noteRequested(target.worktreeId)
    }
  }
  const outcomes = await Promise.all(
    targets.map(async (target, index) => {
      const chatsSettled = releases[index]
      // From the request, not the run: an open while this sleep waits its turn still keeps the VM up.
      const reopened = deps.watchReopen(target.worktreeId)
      if (queue.paused(target) && !hostGone) {
        chatsSettled()
      }
      try {
        const command: LifecycleCommand<WorkspaceSleepAttempt> = {
          kind: 'sleep',
          sleepScope:
            request.projectMovePauseId === undefined && !admit ? sleepScope(target) : undefined,
          sleepVmId: vmId ?? optionalVmId(deps, target),
          bypassPause: hostGone,
          run: async () => {
            // Loaded on its turn, off startup; the queue already holds this sleep's place.
            const { sleepWorkspace } = await import('./workspace-sleep-execution').catch(
              (error: unknown) => {
                load.failure ??= { error }
                throw error
              }
            )
            const assertOwner = () => {
              if (recoveryVmId(deps, target) !== vmId) {
                throw new Error('workspace_vm_changed')
              }
            }
            if (hostGone && !reopened()) {
              assertOwner()
              deps.noteRequested(target.worktreeId)
            }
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
              vmId ? assertOwner : undefined
            )
          },
          outcome: (attempt) => {
            if (attempt.unverifiable) {
              return 'unverifiable'
            }
            return hostGone &&
              attempt.failure === undefined &&
              !attempt.chatFailed &&
              attempt.vmSuspendFailure === undefined &&
              !reopened()
              ? 'recovered'
              : 'settled'
          }
        }
        const submit = (queued: typeof command): Promise<WorkspaceSleepAttempt> =>
          queue.submit(target, queued)
        const { unverifiable: _unverifiable, ...outcome } = await (request.projectMovePauseId
          ? submitWithinTurnWait(submit, command)
          : submit(command))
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
