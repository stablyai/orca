import { createHash } from 'node:crypto'
import {
  normalizeOutboundWebhookFilters,
  parseOutboundWebhookFilters,
  SAFE_OUTBOUND_FOLDER_KEY_RE,
  sameNormalizedWebhookFilters
} from '#shared/outbound-webhooks/outbound-webhook-filters'
import {
  OUTBOUND_AGENT_EVENT_SUMMARIES,
  OutboundWebhookError,
  type OutboundAgentEvent,
  type OutboundAgentEventType,
  type OutboundWebhookDiagnostics,
  type OutboundWebhookFilters,
  type OutboundWebhookPausedReason,
  type OutboundWebhookView
} from '#shared/outbound-webhooks/outbound-webhook-types'
import type {
  OutboundWebhookRegisterInput,
  OutboundWebhookUpdateInput
} from '#shared/rpc-contract/outbound-webhooks/outbound-webhooks-params'
import type { DeliveryDeviceAuthOutcome, DeliveryTarget } from './outbound-webhook-delivery'
import {
  MAX_OUTBOUND_WEBHOOK_SUBSCRIPTIONS,
  type CommittedWebhookRecord,
  type StoredField
} from './outbound-webhook-store'

export function defaultWebhookDiagnostics(): OutboundWebhookDiagnostics {
  return {
    lastDeliveryAt: null,
    lastStatus: null,
    lastError: null,
    consecutiveFailures: 0,
    droppedCount: 0
  }
}

export function deriveWebhookPausedReason(
  record: Pick<
    CommittedWebhookRecord,
    'enabled' | 'revoked' | 'url' | 'secret' | 'unsealAttempted'
  >,
  options?: {
    aclDegraded?: boolean
    authStatus?: DeliveryDeviceAuthOutcome
  }
): OutboundWebhookPausedReason | null {
  if (record.revoked || options?.authStatus === 'revoked') {
    return 'device_revoked'
  }
  if (
    (record.url === null || record.secret === null) &&
    (record.enabled || record.unsealAttempted)
  ) {
    return 'secret_unreadable'
  }
  if (options?.authStatus === 'indeterminate') {
    return 'pairing_unavailable'
  }
  if (options?.aclDegraded) {
    return 'store_paused'
  }
  return null
}

export function isWebhookEffectivelyEnabled(
  record: Pick<CommittedWebhookRecord, 'enabled' | 'revoked' | 'url' | 'secret' | 'unsealAttempted'>
): boolean {
  return (
    record.enabled &&
    record.url !== null &&
    record.secret !== null &&
    deriveWebhookPausedReason(record) === null
  )
}

export function toOutboundWebhookView(
  record: CommittedWebhookRecord,
  diagnostics: OutboundWebhookDiagnostics,
  options?: {
    aclDegraded?: boolean
    authStatus?: DeliveryDeviceAuthOutcome
  }
): OutboundWebhookView {
  const pausedReason = deriveWebhookPausedReason(record, options)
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

export function matchesWebhookFilters(
  filters: OutboundWebhookFilters,
  event: OutboundAgentEvent
): boolean {
  const normalized = normalizeOutboundWebhookFilters(filters)
  if (normalized.executionHostId && event.executionHostId !== normalized.executionHostId) {
    return false
  }
  if (normalized.workspaceId && event.workspaceId !== normalized.workspaceId) {
    return false
  }
  if (normalized.sessionId && event.sessionId !== normalized.sessionId) {
    return false
  }
  if (normalized.dispatchId && event.dispatchId !== normalized.dispatchId) {
    return false
  }
  if (normalized.agent && event.agent !== normalized.agent) {
    return false
  }
  return true
}

export function canonicalWebhookFilters(
  filters: OutboundWebhookFilters | undefined
): OutboundWebhookFilters {
  const parsed = parseOutboundWebhookFilters(filters)
  if (!parsed.ok) {
    throw new OutboundWebhookError('invalid_argument', parsed.message)
  }
  return parsed.filters
}

function hashRegisterPayload(
  callerKey: string,
  input: OutboundWebhookRegisterInput,
  filters: OutboundWebhookFilters
): string {
  const payload = {
    callerKey,
    url: input.url,
    events: [...new Set(input.events)].sort(),
    filters,
    name: input.name ?? null,
    enabled: input.enabled ?? true,
    secretHash: input.secret ? createHash('sha256').update(input.secret).digest('hex') : null
  }
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex')
}

export function computeRegisterFingerprints(
  callerKey: string,
  input: OutboundWebhookRegisterInput
): { primary: string; accepted: ReadonlySet<string> } {
  const canonical = canonicalWebhookFilters(input.filters)
  const primary = hashRegisterPayload(callerKey, input, canonical)
  const accepted = new Set<string>([primary])
  // Preserve compatibility with persisted legacy fingerprints that stored `<host>|folder:<id>` unsplit (with or without matching executionHostId).
  if (
    canonical.executionHostId &&
    canonical.workspaceId &&
    SAFE_OUTBOUND_FOLDER_KEY_RE.test(canonical.workspaceId)
  ) {
    const qualifiedWorkspaceId = `${canonical.executionHostId}|${canonical.workspaceId}`
    const tail = {
      ...(canonical.sessionId ? { sessionId: canonical.sessionId } : {}),
      ...(canonical.dispatchId ? { dispatchId: canonical.dispatchId } : {}),
      ...(canonical.agent ? { agent: canonical.agent } : {})
    }
    accepted.add(
      hashRegisterPayload(callerKey, input, { workspaceId: qualifiedWorkspaceId, ...tail })
    )
    accepted.add(
      hashRegisterPayload(callerKey, input, {
        executionHostId: canonical.executionHostId,
        workspaceId: qualifiedWorkspaceId,
        ...tail
      })
    )
  }
  return { primary, accepted }
}

function sameEventSet(
  left: readonly OutboundAgentEventType[],
  right: readonly OutboundAgentEventType[]
): boolean {
  return left.length === right.length && left.every((event) => right.includes(event))
}

export function findCommittedIdempotentRecord(
  snapshot: ReadonlyMap<string, CommittedWebhookRecord>,
  callerKey: string,
  operationId: string,
  acceptedFingerprints: ReadonlySet<string>
): CommittedWebhookRecord | null {
  for (const record of snapshot.values()) {
    if (record.operationId === operationId && (record.createdByDeviceId ?? 'local') === callerKey) {
      if (!record.operationFingerprint || !acceptedFingerprints.has(record.operationFingerprint)) {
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

/** Pure registration state transition; caller provides generated ID and monotonic generation. */
export function planRegisteredWebhook(args: {
  snapshot: ReadonlyMap<string, CommittedWebhookRecord>
  id: string
  input: OutboundWebhookRegisterInput
  createdByDeviceId: string | null
  fingerprint: string
  secret: string
  sealed: { urlDisplay: string; rawUrlField: StoredField; rawSecretField: StoredField }
  generation: number
  timestamp: number
}): {
  record: CommittedWebhookRecord
  nextSnapshot: Map<string, CommittedWebhookRecord>
} {
  if (args.snapshot.size >= MAX_OUTBOUND_WEBHOOK_SUBSCRIPTIONS) {
    throw new OutboundWebhookError(
      'limit_exceeded',
      `Maximum outbound webhook subscriptions (${MAX_OUTBOUND_WEBHOOK_SUBSCRIPTIONS}) reached`
    )
  }
  const record: CommittedWebhookRecord = {
    id: args.id,
    name: args.input.name ?? null,
    urlDisplay: args.sealed.urlDisplay,
    url: args.input.url,
    secret: args.secret,
    unsealAttempted: true,
    rawUrlField: args.sealed.rawUrlField,
    rawSecretField: args.sealed.rawSecretField,
    events: [...new Set(args.input.events)],
    filters: canonicalWebhookFilters(args.input.filters),
    enabled: args.input.enabled ?? true,
    revoked: false,
    createdByDeviceId: args.createdByDeviceId,
    operationId: args.input.operationId ?? null,
    operationFingerprint: args.input.operationId ? args.fingerprint : null,
    createdAt: args.timestamp,
    updatedAt: args.timestamp,
    generation: args.generation
  }
  const nextSnapshot = new Map(args.snapshot)
  nextSnapshot.set(record.id, record)
  return { record, nextSnapshot }
}

/** Pure update state transition; caller supplies next monotonic generation when delivery criteria change. */
export function planUpdatedWebhook(args: {
  snapshot: ReadonlyMap<string, CommittedWebhookRecord>
  input: OutboundWebhookUpdateInput
  isRevokedFence: (id: string) => boolean
  nextSecret?: string
  nextSealedSecret?: StoredField
  nextGeneration: number
  timestamp: number
}): {
  updated: CommittedWebhookRecord
  deliveryChanged: boolean
  nextSnapshot: Map<string, CommittedWebhookRecord>
} {
  const current = args.snapshot.get(args.input.id)
  if (!current) {
    throw new OutboundWebhookError('not_found', `Outbound webhook not found: ${args.input.id}`)
  }
  const isRevoked = current.revoked || args.isRevokedFence(current.id)
  if (args.input.enabled === true && isRevoked) {
    throw new OutboundWebhookError(
      'device_revoked',
      'Cannot enable a webhook paused by device revocation; delete it and register a new subscription'
    )
  }
  if (args.nextSecret !== undefined && current.url === null) {
    throw new OutboundWebhookError(
      'secret_storage_unavailable',
      'Cannot update secret while the stored webhook URL cannot be unsealed'
    )
  }
  const resolvedSecret = args.nextSecret ?? current.secret
  if (args.input.enabled === true && (current.url === null || resolvedSecret === null)) {
    throw new OutboundWebhookError(
      'secret_storage_unavailable',
      'Cannot enable webhook whose stored credentials cannot be unsealed'
    )
  }
  const nextEvents =
    args.input.events !== undefined ? [...new Set(args.input.events)] : current.events
  const nextFilters =
    args.input.filters !== undefined ? canonicalWebhookFilters(args.input.filters) : current.filters
  const nextEnabled = args.input.enabled !== undefined ? args.input.enabled : current.enabled
  // Compare normalized delivery criteria so equivalent filters, re-enables or reordered events preserve active queues.
  const deliveryChanged =
    !sameEventSet(current.events, nextEvents) ||
    !sameNormalizedWebhookFilters(current.filters, nextFilters) ||
    nextEnabled !== current.enabled ||
    (args.nextSecret !== undefined && args.nextSecret !== current.secret)
  const updated: CommittedWebhookRecord = {
    ...current,
    name: args.input.name !== undefined ? args.input.name : current.name,
    events: nextEvents,
    filters: nextFilters,
    enabled: nextEnabled,
    revoked: isRevoked,
    secret: resolvedSecret,
    unsealAttempted: current.unsealAttempted || args.nextSecret !== undefined,
    rawSecretField: args.nextSealedSecret ?? current.rawSecretField,
    updatedAt: args.timestamp,
    generation: deliveryChanged ? args.nextGeneration : current.generation
  }
  const nextSnapshot = new Map(args.snapshot)
  nextSnapshot.set(updated.id, updated)
  return { updated, deliveryChanged, nextSnapshot }
}

/** Pure synthetic test envelope builder; caller supplies generated eventId and clock value. */
export function buildSyntheticTestEvent(
  record: Pick<CommittedWebhookRecord, 'events'>,
  hostId: string,
  eventId: string,
  timestampMs: number
): OutboundAgentEvent {
  const eventType = record.events[0] ?? 'agent.completed'
  return {
    schemaVersion: 1,
    eventId,
    timestamp: new Date(timestampMs).toISOString(),
    type: eventType,
    source: 'chat',
    hostId,
    state: 'test',
    outcome: 'test',
    summary: OUTBOUND_AGENT_EVENT_SUMMARIES[eventType]
  }
}

/** Pure revocation reconciliation transition using a read-only starting generation (zero side effects). */
export function planRevocationReconciliation(args: {
  snapshot: ReadonlyMap<string, CommittedWebhookRecord>
  statusFor: (deviceId: string) => DeliveryDeviceAuthOutcome
  startingGeneration: number
  timestamp: number
}): {
  fencedIds: string[]
  newlyRevokedIds: string[]
  nextSnapshot: Map<string, CommittedWebhookRecord> | null
} {
  const fencedIds: string[] = []
  const newlyRevokedIds: string[] = []
  let nextSnapshot: Map<string, CommittedWebhookRecord> | null = null
  let nextGen = args.startingGeneration
  for (const record of args.snapshot.values()) {
    if (!record.createdByDeviceId || args.statusFor(record.createdByDeviceId) !== 'revoked') {
      continue
    }
    fencedIds.push(record.id)
    if (!record.revoked) {
      nextSnapshot ??= new Map(args.snapshot)
      nextSnapshot.set(record.id, {
        ...record,
        revoked: true,
        updatedAt: args.timestamp,
        generation: nextGen
      })
      nextGen += 1
      newlyRevokedIds.push(record.id)
    }
  }
  return { fencedIds, newlyRevokedIds, nextSnapshot }
}

export function collectMatchingSubscriptions(
  snapshot: ReadonlyMap<string, CommittedWebhookRecord>,
  event: OutboundAgentEvent,
  isFenced: (id: string) => boolean
): {
  deliverable: CommittedWebhookRecord[]
  recoverable: CommittedWebhookRecord[]
} {
  const deliverable: CommittedWebhookRecord[] = []
  const recoverable: CommittedWebhookRecord[] = []
  for (const record of snapshot.values()) {
    if (!record.enabled || record.revoked || isFenced(record.id)) {
      continue
    }
    if (!record.events.includes(event.type) || !matchesWebhookFilters(record.filters, event)) {
      continue
    }
    if (isWebhookEffectivelyEnabled(record)) {
      deliverable.push(record)
    } else {
      recoverable.push(record)
    }
  }
  return { deliverable, recoverable }
}

export function resolveDeliverableTarget(args: {
  snapshot: ReadonlyMap<string, CommittedWebhookRecord>
  id: string
  expectedGeneration: number
  isDisposed: boolean
  hasLoadFailure: boolean
  isAclDegraded: boolean
  isFenced: (id: string) => boolean
  allowManuallyDisabled?: boolean
}): DeliveryTarget | null {
  if (args.isDisposed || args.hasLoadFailure || args.isAclDegraded) {
    return null
  }
  const record = args.snapshot.get(args.id)
  if (
    !record ||
    record.generation !== args.expectedGeneration ||
    record.revoked ||
    args.isFenced(record.id) ||
    record.url === null ||
    record.secret === null ||
    (!args.allowManuallyDisabled && !record.enabled)
  ) {
    return null
  }
  return {
    generation: record.generation,
    url: record.url,
    secret: record.secret,
    createdByDeviceId: record.createdByDeviceId
  }
}

export function requireTestableRecord(
  snapshot: ReadonlyMap<string, CommittedWebhookRecord>,
  id: string,
  isAclDegraded: boolean,
  isFenced: (id: string) => boolean
): CommittedWebhookRecord {
  if (isAclDegraded) {
    throw new OutboundWebhookError(
      'store_paused',
      'Outbound webhook store is paused because file permissions could not be restricted'
    )
  }
  const record = snapshot.get(id)
  if (!record) {
    throw new OutboundWebhookError('not_found', `Outbound webhook not found: ${id}`)
  }
  if (record.revoked || isFenced(record.id)) {
    throw new OutboundWebhookError(
      'device_revoked',
      'Cannot send test event for a webhook whose paired device has been revoked'
    )
  }
  if (record.url === null || record.secret === null) {
    throw new OutboundWebhookError(
      'secret_storage_unavailable',
      'Outbound webhook credentials are unavailable on this host'
    )
  }
  return record
}
