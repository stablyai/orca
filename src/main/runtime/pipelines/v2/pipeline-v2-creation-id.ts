import { pipelineV2Fingerprint } from '../../../../shared/pipelines/v2/pipeline-v2-fingerprint'

export function pipelineV2CreationIdentity(creationId: string) {
  const key = pipelineV2Fingerprint({ creationId })
  return { id: `v2:${key.slice(0, 48)}`, requestId: `create:${key}` }
}
