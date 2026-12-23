import { LOCAL_TASK_STATUSES, type LocalTask } from '../../shared/local-tasks/local-task'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { getOptionalStringFlag, getRequiredStringFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'

const formatRow = (t: LocalTask): string =>
  [t.id, t.status, t.owner ?? '-', t.project ?? '-', t.title].join('\t')

const formatTask = (t: LocalTask): string =>
  [
    `${t.id}\t${t.title}`,
    `Status: ${t.status}${t.owner ? `\tOwner: ${t.owner}` : ''}`,
    ...(t.project ? [`Project: ${t.project}`] : []),
    ...(t.cancelReason ? [`Cancel reason: ${t.cancelReason}`] : []),
    `Created: ${t.createdAt}${t.createdBy ? ` by ${t.createdBy}` : ''}\tUpdated: ${t.updatedAt}`,
    ...(t.note ? ['', t.note] : [])
  ].join('\n')

const taskLink = (t: LocalTask): string => `[${t.title.replace(/[[\]]/g, '\\$&')}](task:${t.id})`

const id = (context: HandlerContext): string => getRequiredStringFlag(context.flags, 'id')

function statusFilter(context: HandlerContext): (t: LocalTask) => boolean {
  const status = getOptionalStringFlag(context.flags, 'status')
  if (status === undefined) {
    return () => true
  }
  if (status === 'open') {
    return (t) => t.status === 'todo' || t.status === 'in_progress'
  }
  if (!LOCAL_TASK_STATUSES.some((s) => s === status)) {
    throw new RuntimeClientError(
      'invalid_argument',
      `--status must be one of ${[...LOCAL_TASK_STATUSES, 'open'].join(', ')}`
    )
  }
  return (t) => t.status === status
}

const writeTask =
  (method: string, params: (context: HandlerContext) => object, verb: string): CommandHandler =>
  async (context) => {
    const response = await context.client.call<LocalTask>(method, params(context))
    printResult(response, context.json, (t) => `${verb} ${t.id}\t${t.status}\t${t.title}`)
  }

export const LOCAL_TASK_HANDLERS: Record<string, CommandHandler> = {
  'task add': writeTask(
    'localTasks.create',
    ({ flags }) => ({
      title: getRequiredStringFlag(flags, 'title'),
      note: getOptionalStringFlag(flags, 'note'),
      project: getOptionalStringFlag(flags, 'project'),
      createdBy: getOptionalStringFlag(flags, 'as')
    }),
    'Created'
  ),
  'task list': async (context) => {
    const matchesStatus = statusFilter(context)
    const owner = getOptionalStringFlag(context.flags, 'owner')
    const project = getOptionalStringFlag(context.flags, 'project')
    const response = await context.client.call<{ tasks: LocalTask[] }>('localTasks.list')
    const tasks = response.result.tasks.filter(
      (t) =>
        matchesStatus(t) &&
        (owner === undefined || t.owner === owner) &&
        (project === undefined || t.project === project)
    )
    printResult(
      { ...response, result: { tasks } },
      context.json,
      (r) => r.tasks.map(formatRow).join('\n') || 'No tasks.'
    )
  },
  'task show': async (context) => {
    const response = await context.client.call<LocalTask>('localTasks.get', { id: id(context) })
    printResult(response, context.json, formatTask)
  },
  'task claim': writeTask(
    'localTasks.claim',
    (context) => ({ id: id(context), as: getRequiredStringFlag(context.flags, 'as') }),
    'Claimed'
  ),
  'task release': writeTask(
    'localTasks.release',
    (context) => ({
      id: id(context),
      as: getOptionalStringFlag(context.flags, 'as'),
      force: context.flags.has('force')
    }),
    'Released'
  ),
  'task done': writeTask(
    'localTasks.close',
    (context) => ({ id: id(context), status: 'done' }),
    'Closed'
  ),
  'task cancel': writeTask(
    'localTasks.close',
    (context) => ({
      id: id(context),
      status: 'canceled',
      reason: getOptionalStringFlag(context.flags, 'reason')
    }),
    'Canceled'
  ),
  'task link': async (context) => {
    const response = await context.client.call<LocalTask>('localTasks.get', { id: id(context) })
    printResult(
      { ...response, result: { id: response.result.id, link: taskLink(response.result) } },
      context.json,
      (r) => r.link
    )
  }
}
