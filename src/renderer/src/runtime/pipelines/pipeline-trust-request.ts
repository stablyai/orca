import type { RuntimeClientEvent } from '#shared/remote-runtime/session-graph/runtime-client-events'
import { useAppStore } from '@/store'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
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

type PipelineTrustEvent = Extract<RuntimeClientEvent, { type: 'pipelineTrustRequested' }>
type PendingTrust = { request: PipelineTrustEvent; environmentId?: string }

// A request that arrives behind another modal waits for it to close instead of being dropped.
const MAX_PENDING_TRUST = 8
const pending: PendingTrust[] = []
let unsubscribe: (() => void) | null = null

function openNextPipelineTrust(): void {
  if (useAppStore.getState().activeModal !== 'none') {
    return
  }
  const next = pending.shift()
  if (next) {
    useAppStore.getState().openModal('confirm-orca-yaml-hooks', {
      pipelineTrust: next.request,
      environmentId: next.environmentId
    })
  }
  if (!pending.length) {
    unsubscribe?.()
    unsubscribe = null
  }
}

/** Shows a pipeline trust review now, or once the open modal closes. */
export function showPipelineTrust(request: PipelineTrustEvent, environmentId?: string): void {
  const same = (entry: PendingTrust) =>
    entry.environmentId === environmentId &&
    entry.request.repo === request.repo &&
    entry.request.pipelineId === request.pipelineId &&
    entry.request.hash === request.hash
  if (!pending.some(same)) {
    pending.push({ request, environmentId })
    pending.splice(0, Math.max(0, pending.length - MAX_PENDING_TRUST))
  }
  unsubscribe ??= subscribeAppStoreKeys(['activeModal'], openNextPipelineTrust)
  openNextPipelineTrust()
}

export function pipelineTrust(event: RuntimeClientEvent, environmentId?: string): boolean {
  if (event.type !== 'pipelineTrustRequested') {
    return false
  }
  showPipelineTrust(event, environmentId)
  return true
}
