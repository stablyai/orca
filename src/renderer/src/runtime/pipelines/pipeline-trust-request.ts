import type { RuntimeClientEvent } from '#shared/remote-runtime/session-graph/runtime-client-events'
import { useAppStore } from '@/store'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { pipelineSchema } from '#shared/pipelines/pipeline-schema'
import type { PipelineGateRequest } from '#shared/pipelines/pipeline-gate-request'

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

export function isPipelineGateRequest(value: unknown): value is PipelineGateRequest {
  return Boolean(
    value &&
    typeof value === 'object' &&
    'type' in value &&
    value.type === 'pipelineGateRequested' &&
    'runId' in value &&
    typeof value.runId === 'string' &&
    'stageId' in value &&
    typeof value.stageId === 'string' &&
    'pipelineName' in value &&
    typeof value.pipelineName === 'string' &&
    'checks' in value &&
    Array.isArray(value.checks)
  )
}

type PipelineTrustEvent = Extract<RuntimeClientEvent, { type: 'pipelineTrustRequested' }>
type PendingRequest = { key: string; modalData: Record<string, unknown> }

// A request that arrives behind another modal waits for it to close instead of being dropped.
const MAX_PENDING_REQUESTS = 8
const pending: PendingRequest[] = []
let unsubscribe: (() => void) | null = null

function openNextPipelineRequest(): void {
  if (useAppStore.getState().activeModal !== 'none') {
    return
  }
  const next = pending.shift()
  if (next) {
    useAppStore.getState().openModal('confirm-orca-yaml-hooks', next.modalData)
  }
  if (!pending.length) {
    unsubscribe?.()
    unsubscribe = null
  }
}

function showPipelineRequest(entry: PendingRequest): void {
  if (!pending.some((queued) => queued.key === entry.key)) {
    pending.push(entry)
    pending.splice(0, Math.max(0, pending.length - MAX_PENDING_REQUESTS))
  }
  unsubscribe ??= subscribeAppStoreKeys(['activeModal'], openNextPipelineRequest)
  openNextPipelineRequest()
}

/** Shows a pipeline trust review now, or once the open modal closes. */
export function showPipelineTrust(request: PipelineTrustEvent, environmentId?: string): void {
  showPipelineRequest({
    key: JSON.stringify(['trust', environmentId, request.repo, request.pipelineId, request.hash]),
    modalData: { pipelineTrust: request, environmentId }
  })
}

/** Asks a person to decide a waiting pipeline gate, now or once the open modal closes. */
export function showPipelineGate(request: PipelineGateRequest, environmentId?: string): void {
  showPipelineRequest({
    key: JSON.stringify(['gate', environmentId, request.runId, request.stageId, request.attempt]),
    modalData: { pipelineGate: request, environmentId }
  })
}

export function pipelineTrust(event: RuntimeClientEvent, environmentId?: string): boolean {
  if (event.type === 'pipelineGateRequested') {
    showPipelineGate(event, environmentId)
    return true
  }
  if (event.type !== 'pipelineTrustRequested') {
    return false
  }
  showPipelineTrust(event, environmentId)
  return true
}
