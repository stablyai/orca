import type { HandlerGroup } from '../dispatch/handler-group-manifest'

export const GITHUB_HANDLER_GROUP: HandlerGroup = {
  name: 'github',
  keys: ['github prefetch'],
  load: async () => (await import('./github.js')).GITHUB_HANDLERS
}
