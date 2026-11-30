import { createHash } from 'node:crypto'
import { z } from 'zod'
import { lazyZodSchema } from '../../../../../shared/schema/lazy-zod-schema'
import type { WorkerStartInput } from '../../../rpc/methods/orchestration/worker/start/worker-start-input'
import { withRemoteStartWarning } from '../../../rpc/methods/orchestration/worker/start/worker-retry-launch-defaults'
import { inServerTerms } from './remote-owned-answers'
import type { RemoteForwardKey } from './remote-forward-caller'

/** The caller's options a server's start takes; this Orca's own fields, and a lineage claim the
 *  caller made itself, stay here. */
export function serverStartOptions(params: WorkerStartInput) {
  const {
    from: _from,
    run: _run,
    on: _on,
    task: _task,
    deps: _deps,
    parent: _parent,
    chatLineage: _chatLineage,
    inheritedLaunchPreferences: _inheritedLaunchPreferences,
    ...options
  } = params
  return options
}

/** One ID for the Task here and the start there, from the start's retry key, so a retry finds both. */
export function adoptedTaskId(key: string): string {
  return `task_${createHash('sha256').update(`task\n${key}`).digest('hex').slice(0, 12)}`
}

export const StartedOnServer = lazyZodSchema(() =>
  z.object({
    dispatchId: z.string().min(1),
    run: z.object({ id: z.string().min(1) }).optional(),
    agent: z.string().nullable().optional(),
    launch: z.unknown().optional(),
    state: z.string().optional()
  })
)

/** Projects the server's start receipt into this Orca's Run and Task terms. */
export function formatRemoteOwnedStartReceipt(args: {
  receipt: unknown
  serverName: string
  forward: RemoteForwardKey
  retryWarning: string | undefined
  taskId: string
  runId: string
  runCreated: boolean
  keepOpenByDefault: boolean
  serverRunId: string | undefined
  withRun: (receipt: unknown) => unknown
}): unknown {
  const answer = withRemoteStartWarning(
    inServerTerms(args.receipt, { server: args.serverName, forward: args.forward }),
    args.retryWarning
  )
  return args.withRun(
    answer && typeof answer === 'object'
      ? {
          ...answer,
          // This Orca's Run and Task; the server's own Run for them is named apart.
          taskId: args.taskId,
          runId: args.runId,
          runCreated: args.runCreated,
          keepOpenByDefault: args.keepOpenByDefault,
          ...(args.serverRunId ? { serverRunId: args.serverRunId } : {})
        }
      : answer
  )
}
