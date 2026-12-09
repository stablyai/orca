import { OrchestrationError } from '../../orchestration-error'
import { createHash } from 'node:crypto'
import { z } from 'zod'
import { lazyZodSchema } from '../../../../../shared/schema/lazy-zod-schema'
import type { WorkerStartInput } from '../../../rpc/methods/orchestration/worker/start/worker-start-input'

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
    inheritedWorktree: _inheritedWorktree,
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

export function assertRemoteOwnedFreshStart(params: WorkerStartInput): void {
  if (params.terminal) {
    throw new OrchestrationError(
      'invalid_argument',
      '--on starts a fresh worker and cannot reuse a session; omit --terminal to start one with the Task and its brief. No effects were applied.',
      { effectsApplied: false }
    )
  }
}
