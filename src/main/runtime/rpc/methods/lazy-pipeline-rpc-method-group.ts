import { PIPELINE_EVENT_STREAM_METHODS } from '../../../../shared/pipelines/v2/pipeline-event-stream-contract'
import { prefixRpcMethodGroup } from '../lazy-rpc-method-group'

export const LAZY_PIPELINE_RPC_METHOD_GROUP = prefixRpcMethodGroup(
  ['pipeline.'],
  async () => {
    const [{ PIPELINE_METHODS }, { PIPELINE_EVENT_METHODS }] = await Promise.all([
      import('./pipelines/pipelines'),
      import('./pipelines/pipeline-event-stream-methods')
    ])
    return [...PIPELINE_METHODS, ...PIPELINE_EVENT_METHODS]
  },
  { streamingNames: [PIPELINE_EVENT_STREAM_METHODS.subscribe] }
)
