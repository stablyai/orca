import { createHash, randomUUID } from 'node:crypto'
import {
  OUTBOUND_AGENT_EVENT_SUMMARIES,
  OutboundWebhookError,
  type OutboundAgentEvent,
  type OutboundAgentEventType,
  type OutboundWebhookFilters
} from '#shared/outbound-webhooks/outbound-webhook-types'
import type {
  OutboundWebhookRegisterInput,
  OutboundWebhookUpdateInput
} from '#shared/rpc-contract/outbound-webhooks/outbound-webhooks-params'
import {
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity,
  isWorktreeHostIdentity
} from '#shared/worktree/host-qualified-identity'
import type { DeliveryDeviceAuthOutcome, DeliveryTarget } from './outbound-webhook-delivery'
import {
  isWebhookEffectivelyEnabled,
  MAX_OUTBOUND_WEBHOOK_SUBSCRIPTIONS,
  type CommittedWebhookRecord,
  type StoredField
} from './outbound-webhook-store'

export function matchesWebhookFilters(
  filters: OutboundWebhookFilters,
  event: OutboundAgentEvent
): boolean {
  if (filters.executionHostId && event.executionHostId !== filters.executionHostId) {
    return false
  }
  if (filters.workspaceId) {
    if (isWorktreeHostIdentity(filters.workspaceId)) {
      const filterHost = getExecutionHostIdFromWorktreeHostIdentity(filters.workspaceId)
      const filterWorkspace = getWorktreeIdFromHostIdentity(filters.workspaceId)
      if (event.executionHostId !== filterHost || event.workspaceId !== filterWorkspace) {
        return false
      }
    } else if (event.workspaceId !== filters.workspaceId) {
      return false
    }
  }
  if (filters.sessionId && event.sessionId !== filters.sessionId) {
    return false
  }
  if (filters.dispatchId && event.dispatchId !== filters.dispatchId) {
    return false
  }
  if (filters.agent && event.agent !== filters.agent) {
    return false
  }
  return true
}

export function canonicalWebhookFilters(
  filters: OutboundWebhookFilters | undefined
): OutboundWebhookFilters {
  if (!filters) {
    return {}
  }
  return {
    ...(filters.executionHostId ? { executionHostId: filters.executionHostId } : {}),
    ...(filters.workspaceId ? { workspaceId: filters.workspaceId } : {}),
    ...(filters.sessionId ? { sessionId: filters.sessionId } : {}),
    ...(filters.dispatchId ? { dispatchId: filters.dispatchId } : {}),
    ...(filters.agent ? { agent: filters.agent } : {})
  }
}

export function computeRegisterFingerprint(
  callerKey: string,
  input: OutboundWebhookRegisterInput
): string {
  const payload = {
    callerKey,
    url: input.url,
    events: [...new Set(input.events)].sort(),
    filters: canonicalWebhookFilters(input.filters),
    name: input.name ?? null,
    enabled: input.enabled ?? true,
    secretHash: input.secret ? createHash('sha256').update(input.secret).digest('hex') : null
  }
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex')
}

function sameEventSet(
  left: readonly OutboundAgentEventType[],
  right: readonly OutboundAgentEventType[]
): boolean {
  return left.length === right.length && left.every((event) => right.includes(event))
}

function sameFilters(left: OutboundWebhookFilters, right: OutboundWebhookFilters): boolean {
  return (
    left.executionHostId === right.executionHostId &&
    left.workspaceId === right.workspaceId &&
    left.sessionId === right.sessionId &&
    left.dispatchId === right.dispatchId &&
    left.agent === right.agent
  )
}

export function findCommittedIdempotentRecord(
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

export function planRegisteredWebhook(args: {
  snapshot: ReadonlyMap<string, CommittedWebhookRecord>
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
    id: `owh_${randomUUID().replace(/-/g, '')}`,
    name: args.input.name ?? null,
    urlDisplay: args.sealed.urlDisplay,
    url: args.input.url,
    secret: args.secret,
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

export function planUpdatedWebhook(args: {
  snapshot: ReadonlyMap<string, CommittedWebhookRecord>
  input: OutboundWebhookUpdateInput
  isRevokedFence: (id: string) => boolean
  nextSecret?: string
  nextSealedSecret?: StoredField
  nextGeneration: () => number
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
  // Compare normalized delivery criteria so no-op re-enables or reordered events preserve active queues.
  const deliveryChanged =
    !sameEventSet(current.events, nextEvents) ||
    !sameFilters(current.filters, nextFilters) ||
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
    rawSecretField: args.nextSealedSecret ?? current.rawSecretField,
    updatedAt: args.timestamp,
    generation: deliveryChanged ? args.nextGeneration() : current.generation
  }
  const nextSnapshot = new Map(args.snapshot)
  nextSnapshot.set(updated.id, updated)
  return { updated, deliveryChanged, nextSnapshot }
}

export function buildSyntheticTestEvent(
  record: CommittedWebhookRecord,
  hostId: string,
  timestampMs: number
): OutboundAgentEvent {
  const eventType = record.events[0] ?? 'agent.completed'
  return {
    schemaVersion: 1,
    eventId: `evt_${randomUUID().replace(/-/g, '')}`,
    timestamp: new Date(timestampMs).toISOString(),
    type: eventType,
    source: 'chat',
    hostId,
    state: 'test',
    outcome: 'test',
    summary: OUTBOUND_AGENT_EVENT_SUMMARIES[eventType]
  }
}

export function planRevocationReconciliation(args: {
  snapshot: ReadonlyMap<string, CommittedWebhookRecord>
  statusFor: (deviceId: string) => DeliveryDeviceAuthOutcome
  nextGeneration: () => number
  timestamp: number
}): {
  fencedIds: string[]
  newlyRevokedIds: string[]
  nextSnapshot: Map<string, CommittedWebhookRecord> | null
} {
  const fencedIds: string[] = []
  const newlyRevokedIds: string[] = []
  let nextSnapshot: Map<string, CommittedWebhookRecord> | null = null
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
        generation: args.nextGeneration()
      })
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
      'secret_storage_unavailable',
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
