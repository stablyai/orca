// ArkLoop reports each command moved to the background once the client opts in.

import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import type { AcpBackgroundTaskUpdate, AcpDialect, AcpDialectNotification } from './acp-dialect'

export const ARKLOOP_BACKGROUND_TASK_CAPABILITY = 'ark-loop/background-tasks'
const BACKGROUND_TASK_METHOD = 'ark-loop/session/background_task'
const STOP_METHOD = '_ark-loop/session/stop_background_task'

const RUN_STATES = {
  queued: 'working',
  running: 'working',
  succeeded: 'done',
  failed: 'blocked',
  cancelled: 'idle',
  unknown: 'unverifiable'
} as const satisfies Record<string, AcpBackgroundTaskUpdate['state']>

const updateSchema = lazyZodSchema(() =>
  z.looseObject({
    taskId: z.string().min(1),
    toolCallId: z.string().min(1),
    description: z.string().optional(),
    state: z.enum(['queued', 'running', 'succeeded', 'failed', 'cancelled', 'unknown'])
  })
)
const stopSchema = lazyZodSchema(() =>
  z.looseObject({ outcome: z.enum(['stopped', 'already_finished', 'not_found']) })
)

export function arkLoopBackgroundTaskNotification(
  method: string,
  params: unknown
): AcpDialectNotification | undefined {
  if (method.replace(/^_/, '') !== BACKGROUND_TASK_METHOD) {
    return undefined
  }
  const parsed = updateSchema.safeParse(params)
  if (!parsed.success) {
    return { disposition: 'ignore' }
  }
  const { taskId, toolCallId, description, state } = parsed.data
  const label = description?.trim()
  return {
    disposition: 'map',
    backgroundTasks: [
      {
        taskId,
        state: RUN_STATES[state],
        kind: 'command',
        parentToolUseId: toolCallId,
        ...(label ? { label } : {})
      }
    ]
  }
}

export const arkLoopBackgroundTaskStop: NonNullable<AcpDialect['backgroundTaskStop']> = {
  // Releases that know the route reject the missing ids instead.
  probe: { method: STOP_METHOD, params: {} },
  lacksRoute: (error) => error.code === -32601,
  request: (sessionId, taskId) => ({ method: STOP_METHOD, params: { sessionId, taskId } }),
  response: (value) => (stopSchema.parse(value).outcome === 'stopped' ? 'killed' : 'gone')
}
