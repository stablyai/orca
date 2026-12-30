import { randomUUID } from 'node:crypto'
import {
  OUTBOUND_AGENT_EVENT_SUMMARIES,
  type OutboundAgentEvent,
  type OutboundWebhookFilters,
  type OutboundWebhookTestResult,
  type OutboundWebhookView
} from '#shared/outbound-webhooks/outbound-webhook-types'
import type {
  OutboundWebhookRegisterInput,
  OutboundWebhookUpdateInput
} from '#shared/rpc-contract/outbound-webhooks/outbound-webhooks-params'
import { OutboundWebhookDeliveryEngine, type WebhookPostFn } from './outbound-webhook-delivery'
import { decodeWebhookSecret, generateWebhookSecret } from './outbound-webhook-signer'
import {
  OutboundWebhookStore,
  toOutboundWebhookView,
  type LiveOutboundWebhookRecord
} from './outbound-webhook-store'
import {
  readHostWebhookDestinationPolicy,
  resolveAndValidateWebhookTarget,
  type WebhookDestinationPolicy
} from './outbound-webhook-url-guard'

const MAX_SUBSCRIPTIONS = 64

function matchesFilters(filters: OutboundWebhookFilters, event: OutboundAgentEvent): boolean {
  if (filters.workspaceId && event.workspaceId !== filters.workspaceId) {
    return false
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

export type OutboundWebhookServiceOptions = {
  userDataPath: string
  hostId: () => string
  policy?: () => WebhookDestinationPolicy
  postFn?: WebhookPostFn
  allowPlaintext?: boolean
  now?: () => number
}

export class OutboundWebhookService {
  private readonly store: OutboundWebhookStore
  private readonly delivery: OutboundWebhookDeliveryEngine
  private readonly policy: () => WebhookDestinationPolicy
  private readonly now: () => number
  private readonly inFlightOperations = new Map<
    string,
    Promise<{ webhook: OutboundWebhookView; generatedSecret?: string }>
  >()
  private isDeviceAuthorized: (deviceId: string) => boolean = () => false
  private loadPromise: Promise<void> | null = null

  constructor(private readonly options: OutboundWebhookServiceOptions) {
    this.policy = options.policy ?? readHostWebhookDestinationPolicy
    this.now = options.now ?? Date.now
    this.store = new OutboundWebhookStore({
      userDataPath: options.userDataPath,
      allowPlaintext: options.allowPlaintext
    })
    this.delivery = new OutboundWebhookDeliveryEngine(
      this.policy,
      {
        resolveTarget: (id, expectedGeneration) => {
          const record = this.store.get(id)
          if (
            !record ||
            !record.enabled ||
            record.pausedReason !== null ||
            record.generation !== expectedGeneration ||
            !record.url ||
            !record.secret
          ) {
            return null
          }
          if (record.createdByDeviceId && !this.isDeviceAuthorized(record.createdByDeviceId)) {
            return null
          }
          return {
            id: record.id,
            generation: record.generation,
            url: record.url,
            secret: record.secret
          }
        },
        onAttemptComplete: (id, generation, result) => {
          const record = this.store.getLive(id)
          if (!record || record.generation !== generation) {
            return
          }
          record.diagnostics.lastDeliveryAt = this.now()
          record.diagnostics.lastStatus = result.status
          record.diagnostics.lastError = result.error
          record.diagnostics.consecutiveFailures = result.ok
            ? 0
            : record.diagnostics.consecutiveFailures + 1
          void this.store.persist().catch((error) => {
            console.warn('[outbound-webhooks] Failed to persist delivery diagnostics:', error)
          })
        },
        onQueueDropped: (id, generation) => {
          const record = this.store.getLive(id)
          if (!record || record.generation !== generation) {
            return
          }
          record.diagnostics.droppedCount += 1
        }
      },
      options.postFn,
      this.now
    )
  }

  start(): Promise<void> {
    if (!this.loadPromise) {
      this.loadPromise = this.store.load()
    }
    return this.loadPromise
  }

  /** Publishes an already-normalized agent lifecycle event to every matching active subscription. */
  dispatchEvent(event: OutboundAgentEvent): void {
    const rawBody = JSON.stringify(event)
    const deliver = (): void => {
      for (const record of this.store.list()) {
        if (!record.enabled || record.pausedReason !== null || !record.url || !record.secret) {
          continue
        }
        if (!record.events.includes(event.type)) {
          continue
        }
        if (!matchesFilters(record.filters, event)) {
          continue
        }
        this.delivery.enqueue(record.id, record.generation, event.eventId, rawBody)
      }
    }
    if (this.loadPromise) {
      void this.loadPromise.then(deliver)
    } else {
      void this.start().then(deliver)
    }
  }

  /** Sets the runtime fail-closed device gate without mutating persisted subscriptions. */
  setDeviceAuthorizer(authorizer: (deviceId: string) => boolean): void {
    this.isDeviceAuthorized = authorizer
  }

  async register(
    input: OutboundWebhookRegisterInput,
    createdByDeviceId: string | null
  ): Promise<{ webhook: OutboundWebhookView; generatedSecret?: string }> {
    await this.start()
    if (createdByDeviceId && !this.isDeviceAuthorized(createdByDeviceId)) {
      throw new Error('Paired device is no longer authorized to register outbound webhooks')
    }
    if (input.operationId) {
      const existing = this.store.findByOperationId(input.operationId)
      if (existing) {
        return { webhook: toOutboundWebhookView(existing) }
      }
      const inFlight = this.inFlightOperations.get(input.operationId)
      if (inFlight) {
        const result = await inFlight
        return { webhook: result.webhook }
      }
    }
    const work = this.registerValidated(input, createdByDeviceId)
    if (input.operationId) {
      const opId = input.operationId
      this.inFlightOperations.set(opId, work)
      try {
        return await work
      } finally {
        if (this.inFlightOperations.get(opId) === work) {
          this.inFlightOperations.delete(opId)
        }
      }
    }
    return work
  }

  private async registerValidated(
    input: OutboundWebhookRegisterInput,
    createdByDeviceId: string | null
  ): Promise<{ webhook: OutboundWebhookView; generatedSecret?: string }> {
    // Validate destination URL & DNS before storing.
    await resolveAndValidateWebhookTarget(input.url, this.policy())
    // Re-check device authorization, idempotency and capacity after async DNS resolution.
    if (createdByDeviceId && !this.isDeviceAuthorized(createdByDeviceId)) {
      throw new Error('Paired device was revoked before outbound webhook registration completed')
    }
    if (input.operationId) {
      const existing = this.store.findByOperationId(input.operationId)
      if (existing) {
        return { webhook: toOutboundWebhookView(existing) }
      }
    }
    if (this.store.list().length >= MAX_SUBSCRIPTIONS) {
      throw new Error(`Maximum outbound webhook subscriptions (${MAX_SUBSCRIPTIONS}) reached`)
    }
    const generatedSecret = input.secret ? undefined : generateWebhookSecret()
    const secret = input.secret ?? generatedSecret!
    decodeWebhookSecret(secret)

    const sealed = this.store.sealCredentials(input.url, secret)
    const timestamp = this.now()
    const events = [...new Set(input.events)]
    const record: LiveOutboundWebhookRecord = {
      id: `owh_${randomUUID().replace(/-/g, '')}`,
      name: input.name ?? null,
      urlDisplay: sealed.urlDisplay,
      url: input.url,
      secret,
      rawUrlField: sealed.rawUrlField,
      rawSecretField: sealed.rawSecretField,
      events,
      filters: { ...input.filters },
      enabled: input.enabled ?? true,
      pausedReason: null,
      createdByDeviceId,
      operationId: input.operationId ?? null,
      createdAt: timestamp,
      updatedAt: timestamp,
      diagnostics: {
        lastDeliveryAt: null,
        lastStatus: null,
        lastError: null,
        consecutiveFailures: 0,
        droppedCount: 0
      },
      generation: 1
    }
    await this.store.set(record)
    return {
      webhook: toOutboundWebhookView(record),
      ...(generatedSecret ? { generatedSecret } : {})
    }
  }

  async list(includeDisabled = true): Promise<OutboundWebhookView[]> {
    await this.start()
    return this.store
      .list()
      .filter((record) => includeDisabled || (record.enabled && record.pausedReason === null))
      .map(toOutboundWebhookView)
  }

  async update(
    input: OutboundWebhookUpdateInput,
    callerDeviceId: string | null
  ): Promise<{ webhook: OutboundWebhookView; generatedSecret?: string }> {
    await this.start()
    const record = this.store.get(input.id)
    if (!record) {
      throw new Error(`Outbound webhook not found: ${input.id}`)
    }
    if (record.pausedReason === 'secret_unreadable' && input.enabled === true) {
      throw new Error('Cannot enable webhook whose stored secret could not be unsealed')
    }
    let generatedSecret: string | undefined
    if (input.secret || input.rotateSecret) {
      generatedSecret = input.rotateSecret ? generateWebhookSecret() : undefined
      const nextSecret = input.secret ?? generatedSecret!
      decodeWebhookSecret(nextSecret)
      record.rawSecretField = this.store.sealSecret(nextSecret)
      record.secret = nextSecret
    }
    if (input.name !== undefined) {
      record.name = input.name
    }
    if (input.events !== undefined) {
      record.events = [...new Set(input.events)]
    }
    if (input.filters !== undefined) {
      record.filters = { ...input.filters }
    }
    if (input.enabled !== undefined) {
      record.enabled = input.enabled
      if (input.enabled && record.pausedReason === 'device_revoked') {
        // Explicit re-enable clears revocation pause and binds to the re-enabling caller (or local owner).
        record.pausedReason = null
        record.createdByDeviceId = callerDeviceId
      }
    }
    const deliveryChanged =
      input.events !== undefined ||
      input.filters !== undefined ||
      input.enabled !== undefined ||
      input.secret !== undefined ||
      input.rotateSecret === true
    record.updatedAt = this.now()
    if (deliveryChanged) {
      record.generation += 1
    }
    if (!record.enabled || record.pausedReason !== null) {
      this.delivery.cancelSubscription(record.id)
    }
    await this.store.set(record)
    return {
      webhook: toOutboundWebhookView(record),
      ...(generatedSecret ? { generatedSecret } : {})
    }
  }

  async delete(id: string): Promise<boolean> {
    await this.start()
    this.delivery.cancelSubscription(id)
    return this.store.delete(id)
  }

  async test(id: string): Promise<OutboundWebhookTestResult> {
    await this.start()
    const record = this.store.get(id)
    if (!record) {
      throw new Error(`Outbound webhook not found: ${id}`)
    }
    if (!record.url || !record.secret) {
      throw new Error('Outbound webhook credentials are unavailable on this host')
    }
    const eventType = record.events[0] ?? 'agent.completed'
    const eventId = `evt_${randomUUID().replace(/-/g, '')}`
    const synthetic: OutboundAgentEvent = {
      schemaVersion: 1,
      eventId,
      timestamp: new Date(this.now()).toISOString(),
      type: eventType,
      source: 'chat',
      hostId: this.options.hostId(),
      state: 'test',
      outcome: 'test',
      summary: OUTBOUND_AGENT_EVENT_SUMMARIES[eventType]
    }
    const result = await this.delivery.deliverOnce({
      url: record.url,
      secret: record.secret,
      eventId,
      rawBody: JSON.stringify(synthetic)
    })
    return {
      delivered: result.ok,
      status: result.status,
      error: result.error,
      eventId
    }
  }

  /** Pauses any subscription created by a paired device that has been revoked or lost the outbound-webhooks grant. */
  async reconcileDeviceAccess(isDeviceAuthorized: (deviceId: string) => boolean): Promise<void> {
    await this.start()
    let changed = false
    for (const snapshot of this.store.list()) {
      if (!snapshot.createdByDeviceId) {
        continue
      }
      if (
        !isDeviceAuthorized(snapshot.createdByDeviceId) &&
        (snapshot.enabled || snapshot.pausedReason !== 'device_revoked')
      ) {
        const live = this.store.getLive(snapshot.id)
        if (!live) {
          continue
        }
        live.enabled = false
        live.pausedReason = 'device_revoked'
        live.updatedAt = this.now()
        live.generation += 1
        this.delivery.cancelSubscription(live.id)
        changed = true
      }
    }
    if (changed) {
      try {
        await this.store.persist()
      } catch (error) {
        console.warn(
          '[outbound-webhooks] Failed to persist device revocation reconciliation:',
          error
        )
      }
    }
  }

  dispose(): void {
    this.delivery.dispose()
  }
}
