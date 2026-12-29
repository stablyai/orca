import type { RuntimeClientEvent } from '#shared/remote-runtime/session-graph/runtime-client-events'
import { useAppStore } from '@/store'
import { pipelineSchema } from '#shared/pipelines/pipeline-schema'

export function isPipelineTrustRequest(
  value: unknown
): value is Extract<RuntimeClientEvent, { type: 'pipelineTrustRequested' }> {
  return Boolean(
    value &&
    typeof value === 'object' &&
    'type' in value &&
    value.type === 'pipelineTrustRequested' &&
    'repo' in value &&
    typeof value.repo === 'string' &&
    'pipelineId' in value &&
    typeof value.pipelineId === 'string' &&
    'hash' in value &&
    typeof value.hash === 'string' &&
    /^[a-f0-9]{64}$/.test(value.hash) &&
    'definition' in value &&
    pipelineSchema.safeParse(value.definition).success
  )
}

export function pipelineTrust(event: RuntimeClientEvent, environmentId?: string): boolean {
  if (event.type !== 'pipelineTrustRequested') {
    return false
  }
  if (useAppStore.getState().activeModal === 'none') {
    useAppStore
      .getState()
      .openModal('confirm-orca-yaml-hooks', { pipelineTrust: event, environmentId })
  }
  return true
}
