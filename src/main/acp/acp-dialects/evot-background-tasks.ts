// evot's background tasks, timers and crons: its `_evot/background_tasks` notification lists
// every running one (and each that just ended), and `_evot/background_tasks/stop` stops one.

import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type { NativeChatBackgroundTaskBlock } from '../../../shared/native-chat/native-chat-types'
import type { AcpBackgroundTaskUpdate, AcpDialect, AcpDialectNotification } from './acp-dialect'

const TASKS_METHOD = 'evot/background_tasks'
const STOP_METHOD = '_evot/background_tasks/stop'
/** evot announces both methods under this `agentCapabilities._meta` key. */
const CAPABILITY = 'evot/backgroundTasks'

const taskSchema = lazyZodSchema(() =>
  z.looseObject({
    taskId: z.string().min(1),
    kind: z.string(),
    status: z.string(),
    label: z.string().optional(),
    command: z.string().optional(),
    startedAtMs: z.number().int().nonnegative().optional(),
    exitCode: z.number().int().nullish(),
    outputPath: z.string().optional()
  })
)
const listSchema = lazyZodSchema(() =>
  z.looseObject({ sessionId: z.string().min(1), tasks: z.array(z.unknown()) })
)
const stopSchema = lazyZodSchema(() => z.looseObject({ stopped: z.boolean() }))

type EvotTask = z.infer<typeof taskSchema>

function state(task: EvotTask): NativeChatBackgroundTaskBlock['state'] {
  switch (task.status) {
    case 'running':
      // A timer or cron is waiting to fire, not doing work.
      return task.kind === 'shell' ? 'working' : 'monitoring'
    case 'completed':
      return 'done'
    case 'failed':
    case 'timed_out':
      return 'blocked'
    case 'killed':
      return 'idle'
    default:
      return 'unverifiable'
  }
}

function failure(task: EvotTask): string | undefined {
  if (task.status === 'timed_out') {
    return 'Timed out'
  }
  return task.status === 'failed' && task.exitCode != null
    ? `Exited with code ${task.exitCode}`
    : undefined
}

function update(task: EvotTask): AcpBackgroundTaskUpdate {
  const error = failure(task)
  return {
    taskId: task.taskId,
    state: state(task),
    kind: task.kind === 'shell' ? 'command' : 'monitor',
    ...(task.label?.trim() ? { label: task.label.trim() } : {}),
    ...(task.command?.trim() ? { fallbackLabel: task.command.trim() } : {}),
    ...(task.outputPath ? { outputFile: task.outputPath } : {}),
    ...(task.startedAtMs !== undefined ? { startedAt: task.startedAtMs } : {}),
    ...(error ? { error } : {})
  }
}

/** Maps the task list; undefined for any other method. */
export function evotBackgroundTaskNotification(
  method: string,
  params: unknown
): AcpDialectNotification | undefined {
  const canonical = method.startsWith('_') ? method.slice(1) : method
  if (canonical !== TASKS_METHOD) {
    return undefined
  }
  const list = listSchema.safeParse(params)
  if (!list.success) {
    return { disposition: 'ignore' }
  }
  const tasks = list.data.tasks.flatMap((raw) => {
    const task = taskSchema.safeParse(raw)
    return task.success ? [update(task.data)] : []
  })
  return {
    disposition: 'map',
    // Current state, even while a load replays history.
    replay: false,
    backgroundTasks: tasks,
    // A task the list skipped for being malformed is not known to have ended.
    ...(tasks.length === list.data.tasks.length
      ? { backgroundTaskRoster: { sessionId: list.data.sessionId } }
      : {})
  }
}

export const evotBackgroundTaskStop: NonNullable<AcpDialect['backgroundTaskStop']> = {
  supported: (initialized) => {
    const meta = initialized.agentCapabilities?._meta
    return typeof meta === 'object' && meta !== null && CAPABILITY in meta
  },
  // Without a task this is refused as invalid params, which still proves the route.
  probe: { method: STOP_METHOD, params: {} },
  lacksRoute: (error) => error.code === -32601,
  request: (sessionId, taskId) => ({ method: STOP_METHOD, params: { sessionId, taskId } }),
  response: (value) => {
    const parsed = stopSchema.safeParse(value)
    if (!parsed.success) {
      throw new Error('evot returned an invalid background task stop response')
    }
    // Not running any more: it ended on its own, and its list reports how.
    return parsed.data.stopped ? 'killed' : 'gone'
  }
}
