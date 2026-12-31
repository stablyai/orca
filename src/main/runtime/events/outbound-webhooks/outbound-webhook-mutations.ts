import { randomUUID } from 'node:crypto'
import {
  OUTBOUND_AGENT_EVENT_SUMMARIES,
  type OutboundAgentEvent
} from '#shared/outbound-webhooks/outbound-webhook-types'
import type {
  OutboundWebhookRegisterInput,
  OutboundWebhookUpdateInput
} from '#shared/rpc-contract/outbound-webhooks/outbound-webhooks-params'
import type { DeliveryDeviceAuthOutcome, DeliveryTarget } from './outbound-webhook-delivery'
import { canonicalWebhookFilters, matchesWebhookFilters } from './outbound-webhook-diagnostics'
import { decodeWebhookSecret, generateWebhookSecret } from './outbound-webhook-signer'
import {
  isWebhookEffectivelyEnabled,
  MAX_OUTBOUND_WEBHOOK_SUBSCRIPTIONS,
  type CommittedWebhookRecord,
  type OutboundWebhookStore,
  type StoredField
} from './outbound-webhook-store'

export function findCommittedIdempotentRecord(
  snapshot: ReadonlyMap<string, CommittedWebhookRecord>,
  callerKey: string,
  operationId: string,
  fingerprint: string
): CommittedWebhookRecord | null {
  for (const record of snapshot.values()) {
    if (record.operationId === operationId && (record.createdByDeviceId ?? 'local') === callerKey) {
      if (record.operationFingerprint !== fingerprint) {
        throw new Error(
          'idempotency_conflict: operationId was already committed with different parameters'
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
  timestamp: number
}): {
  record: CommittedWebhookRecord
  nextSnapshot: Map<string, CommittedWebhookRecord>
} {
  if (args.snapshot.size >= MAX_OUTBOUND_WEBHOOK_SUBSCRIPTIONS) {
    throw new Error(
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
    generation: 1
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
  timestamp: number
}): {
  updated: CommittedWebhookRecord
  deliveryChanged: boolean
  nextSnapshot: Map<string, CommittedWebhookRecord>
} {
  const current = args.snapshot.get(args.input.id)
  if (!current) {
    throw new Error(`Outbound webhook not found: ${args.input.id}`)
  }
  const isRevoked = current.revoked || args.isRevokedFence(current.id)
  if (args.input.enabled === true && isRevoked) {
    throw new Error(
      'Cannot enable a webhook paused by device revocation; delete it and register a new subscription'
    )
  }
  if (args.nextSecret !== undefined && current.url === null) {
    throw new Error('Cannot update secret while the stored webhook URL cannot be unsealed')
  }
  const resolvedSecret = args.nextSecret ?? current.secret
  if (args.input.enabled === true && (current.url === null || resolvedSecret === null)) {
    throw new Error('Cannot enable webhook whose stored credentials cannot be unsealed')
  }
  const deliveryChanged =
    args.input.events !== undefined ||
    args.input.filters !== undefined ||
    args.input.enabled !== undefined ||
    args.nextSecret !== undefined
  const updated: CommittedWebhookRecord = {
    ...current,
    name: args.input.name !== undefined ? args.input.name : current.name,
    events: args.input.events !== undefined ? [...new Set(args.input.events)] : current.events,
    filters:
      args.input.filters !== undefined
        ? canonicalWebhookFilters(args.input.filters)
        : current.filters,
    enabled: args.input.enabled !== undefined ? args.input.enabled : current.enabled,
    revoked: isRevoked,
    secret: resolvedSecret,
    rawSecretField: args.nextSealedSecret ?? current.rawSecretField,
    updatedAt: args.timestamp,
    generation: deliveryChanged ? current.generation + 1 : current.generation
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
        generation: record.generation + 1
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
): CommittedWebhookRecord[] {
  const matched: CommittedWebhookRecord[] = []
  for (const record of snapshot.values()) {
    if (!isWebhookEffectivelyEnabled(record) || isFenced(record.id)) {
      continue
    }
    if (record.events.includes(event.type) && matchesWebhookFilters(record.filters, event)) {
      matched.push(record)
    }
  }
  return matched
}

export function resolveDeliverableTarget(args: {
  snapshot: ReadonlyMap<string, CommittedWebhookRecord>
  id: string
  expectedGeneration: number
  isAclDegraded: boolean
  isFenced: (id: string) => boolean
  allowManuallyDisabled?: boolean
}): DeliveryTarget | null {
  if (args.isAclDegraded) {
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
    throw new Error(
      'Outbound webhook store is paused because file permissions could not be restricted'
    )
  }
  const record = snapshot.get(id)
  if (!record) {
    throw new Error(`Outbound webhook not found: ${id}`)
  }
  if (record.revoked || isFenced(record.id)) {
    throw new Error('Cannot send test event for a webhook whose paired device has been revoked')
  }
  if (record.url === null || record.secret === null) {
    throw new Error('Outbound webhook credentials are unavailable on this host')
  }
  return record
}

export async function prepareSealedSecretUpdate(
  store: Pick<OutboundWebhookStore, 'sealSecret'>,
  explicit: string | undefined,
  rotate: boolean
): Promise<{ secret: string; sealed: StoredField; generated?: string }> {
  const generated = rotate ? generateWebhookSecret() : undefined
  const secret = explicit ?? generated!
  decodeWebhookSecret(secret)
  return { secret, sealed: await store.sealSecret(secret), generated }
}

export async function prepareRegisteredCredentials(
  store: Pick<OutboundWebhookStore, 'sealCredentials'>,
  url: string,
  explicitSecret: string | undefined
): Promise<{
  secret: string
  generatedSecret?: string
  sealed: { urlDisplay: string; rawUrlField: StoredField; rawSecretField: StoredField }
}> {
  const generatedSecret = explicitSecret ? undefined : generateWebhookSecret()
  const secret = explicitSecret ?? generatedSecret!
  decodeWebhookSecret(secret)
  return { secret, generatedSecret, sealed: await store.sealCredentials(url, secret) }
}
