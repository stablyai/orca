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
  findIdempotentWebhookRecord,
  planRevokedSubscriptions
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
  loadOnceInsideLock: () => Promise<void>
  withMutationLock: <T>(run: () => Promise<T>) => Promise<T>
  isDisposed: () => boolean
  assertNotDisposed: () => void
  assertDeviceAuthorized: (deviceId: string) => Promise<number>
  readFreshSnapshot: () => Promise<{
    generation: number
    statusFor: (deviceId: string) => DeliveryDeviceAuthOutcome
  }>
  markConfirmedRevoked: (id: string) => void
  onDeleted: (id: string) => void
  triggerReconcile: () => void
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

export async function executeWebhookList(
  ctx: WebhookOperationContext,
  includeDisabled: boolean,
  callerDeviceId: string | null
): Promise<OutboundWebhookView[]> {
  await ctx.ensureLoaded()
  ctx.store.assertReadable()
  const initialRecords = [...ctx.store.getSnapshot().values()]
  const scoped = includeDisabled
    ? initialRecords
    : initialRecords.filter((r) => r.enabled && !r.revoked && !ctx.isRevokedFenced(r.id))
  const needsAuth = callerDeviceId !== null || scoped.some((r) => r.createdByDeviceId !== null)
  const authSnapshot = needsAuth ? await ctx.readFreshSnapshot() : null
  if (callerDeviceId !== null) {
    const callerStatus = authSnapshot!.statusFor(callerDeviceId)
    if (callerStatus === 'revoked') {
      ctx.triggerReconcile()
      throw new OutboundWebhookError(
        'device_revoked',
        'Paired device is not authorized for outbound webhooks'
      )
    }
    if (callerStatus !== 'authorized') {
      throw new OutboundWebhookError(
        'pairing_unavailable',
        'Could not verify paired device authorization right now'
      )
    }
  }
  const missingUnsealIds = scoped
    .filter((r) => r.url === null || r.secret === null)
    .map((r) => r.id)
  if (missingUnsealIds.length > 0) {
    await ctx.store.retryUnsealMissing(missingUnsealIds)
  }
  const liveSnapshot = ctx.store.getSnapshot()
  let needsReconcile = false
  const views: OutboundWebhookView[] = []
  for (const initial of scoped) {
    const record = liveSnapshot.get(initial.id)
    if (!record) {
      continue
    }
    const authStatus: DeliveryDeviceAuthOutcome =
      record.createdByDeviceId === null
        ? 'authorized'
        : authSnapshot!.statusFor(record.createdByDeviceId)
    if (authStatus === 'revoked') {
      ctx.markConfirmedRevoked(record.id)
      if (!record.revoked) {
        needsReconcile = true
      }
    }
    views.push(ctx.viewOf(record, authStatus))
  }
  if (needsReconcile) {
    ctx.triggerReconcile()
  }
  return includeDisabled ? views : views.filter((view) => view.enabled)
}

export async function executeWebhookUpdate(
  ctx: WebhookOperationContext,
  input: OutboundWebhookUpdateInput,
  callerDeviceId: string | null
): Promise<{ webhook: OutboundWebhookView; generatedSecret?: string }> {
  ctx.assertNotDisposed()
  await ctx.ensureLoaded()
  ctx.store.assertWritable()
  if (callerDeviceId) {
    await ctx.assertDeviceAuthorized(callerDeviceId)
  }
  if (input.enabled !== false || input.secret !== undefined || input.rotateSecret === true) {
    await ctx.store.retryUnsealMissing([input.id])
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

  const { committed, ownerAuthStatus } = await ctx.runLockedMutation(
    callerDeviceId,
    async (authRevision) => {
      const snapshot = ctx.store.getSnapshot()
      const current = snapshot.get(input.id)
      if (!current) {
        throw new OutboundWebhookError('not_found', `Outbound webhook not found: ${input.id}`)
      }
      let effectiveRevision = authRevision
      const requiredDevices = callerDeviceId ? [callerDeviceId] : []
      let ownerAuthStatus: DeliveryDeviceAuthOutcome = 'authorized'
      let ownerSnapshot: {
        generation: number
        statusFor: (deviceId: string) => DeliveryDeviceAuthOutcome
      } | null = null
      if (current.createdByDeviceId !== null && current.createdByDeviceId !== callerDeviceId) {
        ownerSnapshot = await ctx.readFreshSnapshot()
        ownerAuthStatus = ownerSnapshot.statusFor(current.createdByDeviceId)
        if (ownerAuthStatus === 'revoked') {
          ctx.markConfirmedRevoked(current.id)
          if (input.enabled === true) {
            for (const rec of snapshot.values()) {
              if (
                rec.createdByDeviceId &&
                ownerSnapshot.statusFor(rec.createdByDeviceId) === 'revoked'
              ) {
                ctx.markConfirmedRevoked(rec.id)
              }
            }
            ctx.triggerReconcile()
          }
        } else if (ownerAuthStatus === 'indeterminate') {
          if (input.enabled === true) {
            throw new OutboundWebhookError(
              'pairing_unavailable',
              'Could not verify paired device authorization right now'
            )
          }
        } else if (input.enabled === true) {
          effectiveRevision = Math.max(effectiveRevision, ownerSnapshot.generation)
          requiredDevices.push(current.createdByDeviceId)
        }
      }
      const timestamp = ctx.now()
      const { updated, deliveryChanged } = buildUpdatedWebhookRecord({
        current,
        input,
        isRevoked:
          current.revoked || ctx.isRevokedFenced(current.id) || ownerAuthStatus === 'revoked',
        nextSecret,
        nextSealedSecret,
        timestamp,
        nextGeneration: ctx.store.peekNextGeneration()
      })
      const next = new Map(snapshot).set(updated.id, updated)
      let extraRevokedIds: string[] = []
      if (ownerAuthStatus === 'revoked' && ownerSnapshot) {
        const planned = planRevokedSubscriptions({
          snapshot: next,
          statusFor: ownerSnapshot.statusFor,
          timestamp,
          nextGeneration: Math.max(ctx.store.peekNextGeneration(), updated.generation + 1)
        })
        extraRevokedIds = planned.revokedIds
        if (planned.nextSnapshot) {
          for (const [subId, rec] of planned.nextSnapshot) {
            next.set(subId, rec)
          }
        }
      }
      await ctx.commit(next, requiredDevices, effectiveRevision, () => {
        if (deliveryChanged) {
          ctx.delivery.cancelSubscription(
            updated.id,
            updated.revoked ? 'device_revoked' : 'subscription_cancelled'
          )
        }
        for (const subId of extraRevokedIds) {
          ctx.markConfirmedRevoked(subId)
        }
      })
      return {
        committed: ctx.store.getSnapshot().get(updated.id) ?? updated,
        ownerAuthStatus
      }
    }
  )

  return {
    webhook: ctx.viewOf(committed, ownerAuthStatus),
    ...(generatedSecret ? { generatedSecret } : {})
  }
}

export async function executeWebhookDelete(
  ctx: WebhookOperationContext,
  id: string,
  callerDeviceId: string | null
): Promise<boolean> {
  ctx.assertNotDisposed()
  await ctx.ensureLoaded()
  return ctx.runLockedMutation(callerDeviceId, async (authRevision) => {
    const snapshot = ctx.store.getSnapshot()
    if (!snapshot.has(id)) {
      return false
    }
    const next = new Map(snapshot)
    next.delete(id)
    await ctx.commit(next, callerDeviceId ? [callerDeviceId] : [], authRevision, () => {
      ctx.onDeleted(id)
    })
    return true
  })
}

export async function executeWebhookReconcile(ctx: WebhookOperationContext): Promise<void> {
  if (ctx.isDisposed()) {
    return
  }
  await ctx.withMutationLock(async () => {
    if (ctx.isDisposed()) {
      return
    }
    await ctx.loadOnceInsideLock()
    if (ctx.store.getLoadFailureCode() !== null) {
      return
    }
    const auth = await ctx.readFreshSnapshot()
    const { revokedIds, nextSnapshot } = planRevokedSubscriptions({
      snapshot: ctx.store.getSnapshot(),
      statusFor: auth.statusFor,
      timestamp: ctx.now(),
      nextGeneration: ctx.store.peekNextGeneration()
    })
    for (const id of revokedIds) {
      ctx.markConfirmedRevoked(id)
    }
    if (!nextSnapshot || ctx.store.isAclDegraded()) {
      return
    }
    await ctx.commit(nextSnapshot, [], auth.generation).catch((error) => {
      if (!(error instanceof OutboundWebhookError && error.code === 'service_disposed')) {
        console.warn('[outbound-webhooks] Failed to persist revocation reconciliation:', error)
      }
    })
  })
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
