import { createHash, randomUUID } from 'node:crypto'
import {
  parseOutboundWebhookFilters,
  sameNormalizedWebhookFilters,
  sameOutboundWebhookEventSet
} from '#shared/outbound-webhooks/outbound-webhook-filters'
import {
  OUTBOUND_AGENT_EVENT_SUMMARIES,
  OutboundWebhookError,
  type OutboundAgentEvent,
  type OutboundWebhookDiagnostics,
  type OutboundWebhookFilters,
  type OutboundWebhookPausedReason,
  type OutboundWebhookView
} from '#shared/outbound-webhooks/outbound-webhook-types'
import type {
  OutboundWebhookRegisterInput,
  OutboundWebhookUpdateInput
} from '#shared/rpc-contract/outbound-webhooks/outbound-webhooks-params'
import type {
  DeliveryDeviceAuthOutcome,
  WebhookDeliveryAttemptResult
} from './outbound-webhook-delivery'
import type { CommittedWebhookRecord, StoredField } from './outbound-webhook-store'

function defaultDiagnostics(): OutboundWebhookDiagnostics {
  return {
    lastDeliveryAt: null,
    lastStatus: null,
    lastError: null,
    consecutiveFailures: 0,
    droppedCount: 0
  }
}

export function parseCanonicalFilters(
  filters: OutboundWebhookFilters | undefined
): OutboundWebhookFilters {
  const parsed = parseOutboundWebhookFilters(filters)
  if (!parsed.ok) {
    throw new OutboundWebhookError('invalid_argument', parsed.message)
  }
  return parsed.filters
}

export function computeRegisterFingerprint(
  callerKey: string,
  input: OutboundWebhookRegisterInput
): string {
  const payload = {
    callerKey,
    url: input.url,
    events: [...new Set(input.events)].sort(),
    filters: parseCanonicalFilters(input.filters),
    name: input.name ?? null,
    enabled: input.enabled ?? true,
    secretHash: input.secret ? createHash('sha256').update(input.secret).digest('hex') : null
  }
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex')
}

export function findIdempotentWebhookRecord(
  snapshot: ReadonlyMap<string, CommittedWebhookRecord>,
  callerKey: string,
  operationId: string,
  fingerprint: string
): CommittedWebhookRecord | null {
  for (const record of snapshot.values()) {
    if (record.operationId === operationId && (record.createdByDeviceId ?? 'local') === callerKey) {
      if (record.operationFingerprint !== fingerprint) {
        throw new OutboundWebhookError(
          'idempotency_conflict',
          'operationId was already committed with different parameters'
        )
      }
      return record
    }
  }
  return null
}

export function buildRegisteredWebhookRecord(args: {
  input: OutboundWebhookRegisterInput
  createdByDeviceId: string | null
  fingerprint: string
  secret: string
  sealed: { urlDisplay: string; rawUrlField: StoredField; rawSecretField: StoredField }
  timestamp: number
  generation: number
}): CommittedWebhookRecord {
  const { input, createdByDeviceId, fingerprint, secret, sealed, timestamp, generation } = args
  return {
    id: `owh_${randomUUID().replace(/-/g, '')}`,
    name: input.name ?? null,
    urlDisplay: sealed.urlDisplay,
    url: input.url,
    secret,
    rawUrlField: sealed.rawUrlField,
    rawSecretField: sealed.rawSecretField,
    events: [...new Set(input.events)],
    filters: parseCanonicalFilters(input.filters),
    enabled: input.enabled ?? true,
    revoked: false,
    createdByDeviceId,
    operationId: input.operationId ?? null,
    operationFingerprint: input.operationId ? fingerprint : null,
    createdAt: timestamp,
    updatedAt: timestamp,
    generation
  }
}

export function buildUpdatedWebhookRecord(args: {
  current: CommittedWebhookRecord
  input: OutboundWebhookUpdateInput
  isRevoked: boolean
  nextSecret: string | undefined
  nextSealedSecret: StoredField | undefined
  timestamp: number
  nextGeneration: number
}): { updated: CommittedWebhookRecord; deliveryChanged: boolean } {
  const { current, input, isRevoked, nextSecret, nextSealedSecret, timestamp, nextGeneration } =
    args
  if (input.enabled === true && isRevoked) {
    throw new OutboundWebhookError(
      'device_revoked',
      'Cannot enable a webhook paused by device revocation; delete it and register a new subscription'
    )
  }
  if (nextSecret !== undefined && current.url === null) {
    throw new OutboundWebhookError(
      'secret_storage_unavailable',
      'Cannot update secret while the stored webhook URL cannot be unsealed'
    )
  }
  const resolvedSecret = nextSecret ?? current.secret
  if (input.enabled === true && (current.url === null || resolvedSecret === null)) {
    throw new OutboundWebhookError(
      'secret_storage_unavailable',
      'Cannot enable webhook whose stored credentials cannot be unsealed'
    )
  }
  const nextEvents = input.events !== undefined ? [...new Set(input.events)] : current.events
  const nextFilters =
    input.filters !== undefined ? parseCanonicalFilters(input.filters) : current.filters
  const nextEnabled = input.enabled !== undefined ? input.enabled : current.enabled
  const deliveryChanged =
    !sameOutboundWebhookEventSet(current.events, nextEvents) ||
    !sameNormalizedWebhookFilters(current.filters, nextFilters) ||
    nextEnabled !== current.enabled ||
    isRevoked !== current.revoked ||
    (nextSecret !== undefined && nextSecret !== current.secret)
  return {
    deliveryChanged,
    updated: {
      ...current,
      name: input.name !== undefined ? input.name : current.name,
      events: nextEvents,
      filters: nextFilters,
      enabled: nextEnabled,
      revoked: isRevoked,
      secret: resolvedSecret,
      rawSecretField: nextSealedSecret ?? current.rawSecretField,
      updatedAt: timestamp,
      generation: deliveryChanged ? nextGeneration : current.generation
    }
  }
}

export function buildSyntheticWebhookTestEvent(args: {
  eventId: string
  record: CommittedWebhookRecord
  hostId: string
  timestamp: number
}): OutboundAgentEvent {
  const eventType = args.record.events[0] ?? 'agent.completed'
  return {
    schemaVersion: 1,
    eventId: args.eventId,
    timestamp: new Date(args.timestamp).toISOString(),
    type: eventType,
    source: 'chat',
    hostId: args.hostId,
    state: 'test',
    outcome: 'test',
    summary: OUTBOUND_AGENT_EVENT_SUMMARIES[eventType]
  }
}

export function planRevokedSubscriptions(args: {
  snapshot: ReadonlyMap<string, CommittedWebhookRecord>
  statusFor: (deviceId: string) => DeliveryDeviceAuthOutcome
  timestamp: number
  nextGeneration: number
}): { revokedIds: string[]; nextSnapshot: Map<string, CommittedWebhookRecord> | null } {
  const revokedIds: string[] = []
  let nextSnapshot: Map<string, CommittedWebhookRecord> | null = null
  let gen = args.nextGeneration
  for (const record of args.snapshot.values()) {
    if (!record.createdByDeviceId || args.statusFor(record.createdByDeviceId) !== 'revoked') {
      continue
    }
    revokedIds.push(record.id)
    if (!record.revoked) {
      nextSnapshot ??= new Map(args.snapshot)
      nextSnapshot.set(record.id, {
        ...record,
        revoked: true,
        updatedAt: args.timestamp,
        generation: gen++
      })
    }
  }
  return { revokedIds, nextSnapshot }
}

export function preserveRecoveredCredentials(
  nextSnapshot: ReadonlyMap<string, CommittedWebhookRecord>,
  liveSnapshot: ReadonlyMap<string, CommittedWebhookRecord>
): ReadonlyMap<string, CommittedWebhookRecord> {
  let merged: Map<string, CommittedWebhookRecord> | null = null
  for (const [id, record] of nextSnapshot) {
    const live = liveSnapshot.get(id)
    if (
      !live ||
      live.rawUrlField.kind !== record.rawUrlField.kind ||
      live.rawUrlField.value !== record.rawUrlField.value ||
      live.rawSecretField.kind !== record.rawSecretField.kind ||
      live.rawSecretField.value !== record.rawSecretField.value
    ) {
      continue
    }
    const url = record.url ?? live.url
    const secret = record.secret ?? live.secret
    if (url !== record.url || secret !== record.secret) {
      merged ??= new Map(nextSnapshot)
      merged.set(id, { ...record, url, secret })
    }
  }
  return merged ?? nextSnapshot
}

export function createCommitAuthHooks(args: {
  requiredDeviceIds: readonly string[]
  expectedAuthRevision: number
  isDisposed: () => boolean
  getAuthRevision: () => number
  getProviderRevision: () => number
  peekStatus: (deviceId: string) => DeliveryDeviceAuthOutcome
  readFreshSnapshot: () => Promise<{
    generation: number
    statusFor: (deviceId: string) => DeliveryDeviceAuthOutcome
  }>
  onRevoked: () => void
}): { beforePublish?: () => Promise<boolean>; shouldPublish: () => boolean } {
  const { requiredDeviceIds, expectedAuthRevision } = args
  return {
    beforePublish:
      requiredDeviceIds.length === 0
        ? undefined
        : async () => {
            if (args.isDisposed()) {
              return false
            }
            const fresh = await args.readFreshSnapshot()
            for (const id of requiredDeviceIds) {
              const outcome = fresh.statusFor(id)
              if (outcome !== 'authorized') {
                if (outcome === 'revoked') {
                  args.onRevoked()
                }
                throw commitAuthRejectionError(requiredDeviceIds, () => outcome, outcome)
              }
            }
            return Math.max(args.getAuthRevision(), fresh.generation) === expectedAuthRevision
          },
    shouldPublish: () =>
      !args.isDisposed() &&
      (requiredDeviceIds.length === 0 ||
        (Math.max(args.getAuthRevision(), args.getProviderRevision()) === expectedAuthRevision &&
          requiredDeviceIds.every((id) => args.peekStatus(id) === 'authorized')))
  }
}

export function commitAuthRejectionError(
  requiredDeviceIds: readonly string[],
  peekStatus: (deviceId: string) => DeliveryDeviceAuthOutcome,
  freshOutcome?: DeliveryDeviceAuthOutcome | null
): OutboundWebhookError {
  if (freshOutcome === 'revoked') {
    return new OutboundWebhookError(
      'device_revoked',
      'Paired device is not authorized for outbound webhooks'
    )
  }
  if (freshOutcome === 'indeterminate') {
    return new OutboundWebhookError(
      'pairing_unavailable',
      'Paired device authorization could not be verified'
    )
  }
  for (const id of requiredDeviceIds) {
    const live = peekStatus(id)
    if (live === 'revoked') {
      return new OutboundWebhookError(
        'device_revoked',
        'Paired device is not authorized for outbound webhooks'
      )
    }
    if (live === 'indeterminate') {
      return new OutboundWebhookError(
        'pairing_unavailable',
        'Paired device authorization could not be verified'
      )
    }
  }
  return new OutboundWebhookError(
    'pairing_changed',
    'Paired device authorization changed before commit completed; retry'
  )
}

export function resolveWebhookPausedReason(args: {
  record: CommittedWebhookRecord
  authStatus: DeliveryDeviceAuthOutcome
  revokedFenced: boolean
  aclDegraded: boolean
}): OutboundWebhookPausedReason | null {
  const { record, authStatus, revokedFenced, aclDegraded } = args
  if (record.revoked || revokedFenced || authStatus === 'revoked') {
    return 'device_revoked'
  }
  if (record.url === null || record.secret === null) {
    return 'secret_unreadable'
  }
  if (authStatus === 'indeterminate') {
    return 'pairing_unavailable'
  }
  if (aclDegraded) {
    return 'store_paused'
  }
  return null
}

export function toOutboundWebhookView(args: {
  record: CommittedWebhookRecord
  authStatus: DeliveryDeviceAuthOutcome
  revokedFenced: boolean
  aclDegraded: boolean
  diagnostics: OutboundWebhookDiagnostics
}): OutboundWebhookView {
  const { record, authStatus, revokedFenced, aclDegraded, diagnostics } = args
  const pausedReason = resolveWebhookPausedReason({
    record,
    authStatus,
    revokedFenced,
    aclDegraded
  })
  return {
    id: record.id,
    name: record.name,
    urlDisplay: record.urlDisplay,
    events: [...record.events],
    filters: { ...record.filters },
    enabled: record.enabled && pausedReason === null,
    pausedReason,
    createdByDeviceId: record.createdByDeviceId,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    diagnostics: { ...diagnostics }
  }
}

/** Generation-scoped in-memory delivery diagnostics for active subscriptions. */
export class OutboundWebhookDiagnosticsTracker {
  private readonly entries = new Map<
    string,
    { generation: number; stats: OutboundWebhookDiagnostics }
  >()

  get(id: string, generation: number): OutboundWebhookDiagnostics {
    const existing = this.entries.get(id)
    return existing && existing.generation === generation ? existing.stats : defaultDiagnostics()
  }

  recordAttempt(
    id: string,
    generation: number,
    timestamp: number,
    result: WebhookDeliveryAttemptResult
  ): void {
    const prev = this.get(id, generation)
    this.entries.set(id, {
      generation,
      stats: {
        ...prev,
        lastDeliveryAt: timestamp,
        lastStatus: result.status,
        lastError: result.error,
        consecutiveFailures: result.ok ? 0 : prev.consecutiveFailures + 1
      }
    })
  }

  recordDropped(id: string, generation: number): void {
    const prev = this.get(id, generation)
    this.entries.set(id, {
      generation,
      stats: { ...prev, droppedCount: prev.droppedCount + 1 }
    })
  }

  delete(id: string): void {
    this.entries.delete(id)
  }
}
