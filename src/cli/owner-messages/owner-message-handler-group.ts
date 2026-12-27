import type { HandlerGroup } from '../dispatch/handler-group-manifest'

export const OWNER_MESSAGE_HANDLER_GROUP: HandlerGroup = {
  name: 'owner-messages',
  keys: [
    'question add',
    'question update',
    'question list',
    'question remove',
    'note add',
    'note update',
    'note list',
    'note remove'
  ],
  load: async () => (await import('./owner-messages.js')).OWNER_MESSAGE_HANDLERS
}
