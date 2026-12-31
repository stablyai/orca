import { randomUUID } from 'node:crypto'
import {
  OutboundWebhookError,
  type OutboundWebhookTestResult,
  type OutboundWebhookView
} from '#shared/outbound-webhooks/outbound-webhook-types'
import type {
  OutboundWebhookRegisterInput,
  OutboundWebhookUpdateInput
} from '#shared/rpc-contract/outbound-webhooks/outbound-webhooks-params'
import type {
  DeliveryDeviceAuthOutcome,
  OutboundWebhookDeliveryEngine
} from './outbound-webhook-delivery'
import { raceWithTimeout } from './outbound-webhook-http-client'
import {
  buildRegisteredWebhookRecord,
  buildSyntheticWebhookTestEvent,
  buildUpdatedWebhookRecord,
  computeRegisterFingerprint,
  findIdempotentWebhookRecord
} from './outbound-webhook-records'
import { decodeWebhookSecret, generateWebhookSecret } from './outbound-webhook-signer'
import {
  MAX_OUTBOUND_WEBHOOK_SUBSCRIPTIONS,
  type CommittedWebhookRecord,
  type OutboundWebhookStore,
  type StoredField
} from './outbound-webhook-store'
import {
  resolveAndValidateWebhookTarget,
  type WebhookDestinationPolicy
} from './outbound-webhook-url-guard'

export type WebhookOperationContext = {
  store: OutboundWebhookStore
  delivery: OutboundWebhookDeliveryEngine
  policy: () => WebhookDestinationPolicy
  now: () => number
  hostId: () => string
  attemptTimeoutMs: number
  shutdownSignal: AbortSignal
  ensureLoaded: () => Promise<void>
  assertNotDisposed: () => void
  assertDeviceAuthorized: (deviceId: string) => Promise<number>
  readFreshAuthStatus: (deviceId: string) => Promise<DeliveryDeviceAuthOutcome>
  runLockedMutation: <T>(
    callerDeviceId: string | null,
    work: (authRevision: number) => Promise<T>
  ) => Promise<T>
  commit: (
    nextSnapshot: ReadonlyMap<string, CommittedWebhookRecord>,
    requiredDeviceIds: readonly string[],
    expectedAuthRevision: number,
    onPublished?: () => void
  ) => Promise<void>
  isRevokedFenced: (id: string) => boolean
  viewOf: (
    record: CommittedWebhookRecord,
    authStatus: DeliveryDeviceAuthOutcome
  ) => OutboundWebhookView
}

function assertCapacity(size: number): void {
  if (size >= MAX_OUTBOUND_WEBHOOK_SUBSCRIPTIONS) {
    throw new OutboundWebhookError(
      'limit_exceeded',
      `Maximum outbound webhook subscriptions (${MAX_OUTBOUND_WEBHOOK_SUBSCRIPTIONS}) reached`
    )
  }
}

export async function executeWebhookRegister(
  ctx: WebhookOperationContext,
  input: OutboundWebhookRegisterInput,
  createdByDeviceId: string | null
): Promise<{ webhook: OutboundWebhookView; generatedSecret?: string }> {
  ctx.assertNotDisposed()
  await ctx.ensureLoaded()
  ctx.store.assertWritable()
  if (createdByDeviceId) {
    await ctx.assertDeviceAuthorized(createdByDeviceId)
  }
  const callerKey = createdByDeviceId ?? 'local'
  const fingerprint = computeRegisterFingerprint(callerKey, input)
  if (input.operationId) {
    const existing = findIdempotentWebhookRecord(
      ctx.store.getSnapshot(),
      callerKey,
      input.operationId,
      fingerprint
    )
    if (existing) {
      await ctx.store.retryUnsealMissing([existing.id])
      const latest = ctx.store.getSnapshot().get(existing.id)
      if (latest) {
        return { webhook: ctx.viewOf(latest, 'authorized') }
      }
    }
  }
  assertCapacity(ctx.store.getSnapshot().size)
  await resolveAndValidateWebhookTarget(input.url, ctx.policy(), { signal: ctx.shutdownSignal })
  ctx.assertNotDisposed()
  const generatedSecret = input.secret ? undefined : generateWebhookSecret()
  const secret = input.secret ?? generatedSecret!
  decodeWebhookSecret(secret)
  const sealed = await ctx.store.sealCredentials(input.url, secret)

  return ctx.runLockedMutation(createdByDeviceId, async (authRevision) => {
    const snapshot = ctx.store.getSnapshot()
    if (input.operationId) {
      const existing = findIdempotentWebhookRecord(
        snapshot,
        callerKey,
        input.operationId,
        fingerprint
      )
      if (existing) {
        return { webhook: ctx.viewOf(existing, 'authorized') }
      }
    }
    assertCapacity(snapshot.size)
    const record = buildRegisteredWebhookRecord({
      input,
      createdByDeviceId,
      fingerprint,
      secret,
      sealed,
      timestamp: ctx.now(),
      generation: ctx.store.peekNextGeneration()
    })
    const next = new Map(snapshot).set(record.id, record)
    await ctx.commit(next, createdByDeviceId ? [createdByDeviceId] : [], authRevision)
    return {
      webhook: ctx.viewOf(record, 'authorized'),
      ...(generatedSecret ? { generatedSecret } : {})
    }
  })
}

export async function executeWebhookUpdate(
  ctx: WebhookOperationContext,
  input: OutboundWebhookUpdateInput,
  callerDeviceId: string | null
): Promise<{ webhook: OutboundWebhookView; generatedSecret?: string }> {
  ctx.assertNotDisposed()
  await ctx.ensureLoaded()
  ctx.store.assertWritable()
  if (input.enabled !== false || input.secret !== undefined || input.rotateSecret === true) {
    await ctx.store.retryUnsealMissing([input.id])
  }
  if (callerDeviceId) {
    await ctx.assertDeviceAuthorized(callerDeviceId)
  }
  let nextSecret: string | undefined
  let generatedSecret: string | undefined
  let nextSealedSecret: StoredField | undefined
  if (input.secret || input.rotateSecret) {
    generatedSecret = input.rotateSecret ? generateWebhookSecret() : undefined
    nextSecret = input.secret ?? generatedSecret!
    decodeWebhookSecret(nextSecret)
    nextSealedSecret = await ctx.store.sealField(nextSecret)
  }

  const committed = await ctx.runLockedMutation(callerDeviceId, async (authRevision) => {
    const snapshot = ctx.store.getSnapshot()
    const current = snapshot.get(input.id)
    if (!current) {
      throw new OutboundWebhookError('not_found', `Outbound webhook not found: ${input.id}`)
    }
    let effectiveRevision = authRevision
    const requiredDevices = callerDeviceId ? [callerDeviceId] : []
    if (
      input.enabled === true &&
      current.createdByDeviceId &&
      current.createdByDeviceId !== callerDeviceId
    ) {
      effectiveRevision = await ctx.assertDeviceAuthorized(current.createdByDeviceId)
      requiredDevices.push(current.createdByDeviceId)
    }
    const { updated, deliveryChanged } = buildUpdatedWebhookRecord({
      current,
      input,
      isRevoked: current.revoked || ctx.isRevokedFenced(current.id),
      nextSecret,
      nextSealedSecret,
      timestamp: ctx.now(),
      nextGeneration: ctx.store.peekNextGeneration()
    })
    const next = new Map(snapshot).set(updated.id, updated)
    await ctx.commit(next, requiredDevices, effectiveRevision, () => {
      if (deliveryChanged) {
        ctx.delivery.cancelSubscription(updated.id)
      }
    })
    return updated
  })

  const authStatus: DeliveryDeviceAuthOutcome =
    committed.createdByDeviceId === null ||
    callerDeviceId === committed.createdByDeviceId ||
    input.enabled === true
      ? 'authorized'
      : await ctx.readFreshAuthStatus(committed.createdByDeviceId)
  return {
    webhook: ctx.viewOf(committed, authStatus),
    ...(generatedSecret ? { generatedSecret } : {})
  }
}

export async function executeWebhookTest(
  ctx: WebhookOperationContext,
  id: string,
  callerDeviceId: string | null
): Promise<OutboundWebhookTestResult> {
  ctx.assertNotDisposed()
  const deadlineAt = ctx.now() + ctx.attemptTimeoutMs
  const eventId = `evt_${randomUUID().replace(/-/g, '')}`
  const handle = ctx.delivery.beginTest(id, callerDeviceId)
  try {
    const loaded = await raceWithTimeout(
      ctx.ensureLoaded().then(() => ctx.store.retryUnsealMissing([id])),
      deadlineAt - ctx.now(),
      handle.signal
    )
    if (loaded === 'timeout') {
      return { delivered: false, status: null, error: 'timeout', eventId }
    }
    if (loaded === 'aborted' || handle.signal.aborted) {
      return { delivered: false, status: null, error: handle.abortResult().error, eventId }
    }
    ctx.assertNotDisposed()
    ctx.store.assertWritable()
    const record = ctx.store.getSnapshot().get(id)
    if (!record) {
      throw new OutboundWebhookError('not_found', `Outbound webhook not found: ${id}`)
    }
    if (record.revoked || ctx.isRevokedFenced(record.id)) {
      throw new OutboundWebhookError(
        'device_revoked',
        'Cannot send test event for a revoked webhook'
      )
    }
    if (record.url === null || record.secret === null) {
      throw new OutboundWebhookError(
        'secret_storage_unavailable',
        'Outbound webhook credentials are unavailable'
      )
    }
    const remainingMs = deadlineAt - ctx.now()
    if (remainingMs <= 0) {
      return { delivered: false, status: null, error: 'timeout', eventId }
    }
    const synthetic = buildSyntheticWebhookTestEvent({
      eventId,
      record,
      hostId: ctx.hostId(),
      timestamp: ctx.now()
    })
    const result = await ctx.delivery.deliverTest({
      handle,
      subscriptionId: record.id,
      expectedGeneration: record.generation,
      eventId,
      rawBody: JSON.stringify(synthetic),
      callerDeviceId,
      timeoutMs: remainingMs
    })
    return { delivered: result.ok, status: result.status, error: result.error, eventId }
  } finally {
    handle.release()
  }
}
