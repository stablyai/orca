import type { HandlerGroup } from '../dispatch/handler-group-manifest'

/** Lazy route table for `orca group …`; task-group CLI is local-only and uses bots.taskGroups.*. */
export const TASK_GROUP_HANDLER_GROUP: HandlerGroup = {
  name: 'task-group',
  keys: ['group create', 'group list', 'group show', 'group send', 'group archive', 'group delete'],
  load: async () => (await import('./task-group.js')).TASK_GROUP_HANDLERS
}
