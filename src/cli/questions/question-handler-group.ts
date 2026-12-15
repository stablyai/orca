import type { HandlerGroup } from '../dispatch/handler-group-manifest'

export const QUESTION_HANDLER_GROUP: HandlerGroup = {
  name: 'question',
  keys: ['question add', 'question update', 'question remove', 'question list'],
  load: async () => (await import('./question.js')).QUESTION_HANDLERS
}
