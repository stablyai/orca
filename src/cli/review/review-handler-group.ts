import type { HandlerGroup } from '../dispatch/handler-group-manifest'

export const REVIEW_HANDLER_GROUP: HandlerGroup = {
  name: 'review',
  keys: ['review run', 'review findings', 'review reviewers', 'review status', 'review cancel'],
  load: async () => (await import('./review.js')).REVIEW_HANDLERS
}
