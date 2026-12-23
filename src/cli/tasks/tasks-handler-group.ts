import type { HandlerGroup } from '../dispatch/handler-group-manifest'

export const TASKS_HANDLER_GROUP: HandlerGroup = {
  name: 'tasks',
  keys: ['tasks sources', 'tasks list'],
  load: async () => (await import('./tasks.js')).TASKS_HANDLERS
}
