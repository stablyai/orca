import type { HandlerGroup } from '../dispatch/handler-group-manifest'

export const LOCAL_TASKS_HANDLER_GROUP: HandlerGroup = {
  name: 'task',
  keys: [
    'task add',
    'task list',
    'task show',
    'task claim',
    'task release',
    'task done',
    'task cancel',
    'task link'
  ],
  load: async () => (await import('./local-tasks.js')).LOCAL_TASK_HANDLERS
}
