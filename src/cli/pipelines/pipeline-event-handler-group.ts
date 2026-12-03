import type { HandlerGroup } from '../dispatch/handler-group-manifest'
import { PIPELINE_EVENT_COMMAND_SPECS } from '../specs/pipeline-event-stream'

export const PIPELINE_EVENT_HANDLER_GROUP: HandlerGroup = {
  name: 'pipeline-events',
  keys: PIPELINE_EVENT_COMMAND_SPECS.map((spec) => spec.path.join(' ')),
  load: async () => (await import('./pipeline-event-stream.js')).PIPELINE_EVENT_COMMAND_HANDLERS
}
