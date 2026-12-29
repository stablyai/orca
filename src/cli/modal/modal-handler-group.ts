import type { HandlerGroup } from '../dispatch/handler-group-manifest'

export const MODAL_HANDLER_GROUP: HandlerGroup = {
  name: 'modal',
  keys: ['modal connect', 'modal status', 'modal disconnect', 'modal containers'],
  load: async () => (await import('./modal.js')).MODAL_HANDLERS
}
