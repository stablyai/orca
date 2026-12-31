import { PrioritySemaphore } from '#shared/concurrency/priority-semaphore'
import {
  OutboundWebhookError,
  type OutboundWebhookView
} from '#shared/outbound-webhooks/outbound-webhook-types'
import type { OutboundWebhookRegisterInput } from '#shared/rpc-contract/outbound-webhooks/outbound-webhooks-params'
import {
  computeRegisterFingerprints,
  findCommittedIdempotentRecord
} from './outbound-webhook-mutations'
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

const MAX_CONCURRENT_REGISTRATIONS = 8

export type RegisterResult = { webhook: OutboundWebhookView; generatedSecret?: string }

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

/** Bounds concurrent registration DNS/sealing work and deduplicates in-flight idempotent operationIds. */
export class OutboundWebhookRegistrationGate {
  private readonly semaphore = new PrioritySemaphore(MAX_CONCURRENT_REGISTRATIONS)
  private readonly inFlight = new Map<
    string,
    { fingerprint: string; promise: Promise<RegisterResult> }
  >()

  async run(args: {
    input: OutboundWebhookRegisterInput
    createdByDeviceId: string | null
    getSnapshot: () => ReadonlyMap<string, CommittedWebhookRecord>
    refreshTarget: (id: string) => Promise<void>
    toView: (record: CommittedWebhookRecord) => OutboundWebhookView
    policy: () => WebhookDestinationPolicy
    store: Pick<OutboundWebhookStore, 'sealCredentials'>
    shutdownSignal: AbortSignal
    assertNotDisposed: () => void
    commitPrepared: (prepared: {
      callerKey: string
      fingerprint: string
      acceptedFingerprints: ReadonlySet<string>
      secret: string
      generatedSecret?: string
      sealed: { urlDisplay: string; rawUrlField: StoredField; rawSecretField: StoredField }
    }) => Promise<RegisterResult>
  }): Promise<RegisterResult> {
    const callerKey = args.createdByDeviceId ?? 'local'
    const { primary: fingerprint, accepted: acceptedFingerprints } = computeRegisterFingerprints(
      callerKey,
      args.input
    )
    const opKey = args.input.operationId ? `${callerKey}\0${args.input.operationId}` : null
    if (opKey) {
      const pending = this.inFlight.get(opKey)
      if (pending) {
        if (pending.fingerprint !== fingerprint) {
          throw new OutboundWebhookError(
            'idempotency_conflict',
            'operationId is already in use with different parameters'
          )
        }
        return { webhook: (await pending.promise).webhook }
      }
      const existing = findCommittedIdempotentRecord(
        args.getSnapshot(),
        callerKey,
        args.input.operationId!,
        acceptedFingerprints
      )
      if (existing) {
        await args.refreshTarget(existing.id)
        args.assertNotDisposed()
        const latest = args.getSnapshot().get(existing.id)
        if (latest) {
          return { webhook: args.toView(latest) }
        }
        // Record was deleted (or replaced) while refreshing; re-check in-flight and committed state before registering.
        const replacementPending = this.inFlight.get(opKey)
        if (replacementPending) {
          if (replacementPending.fingerprint !== fingerprint) {
            throw new OutboundWebhookError(
              'idempotency_conflict',
              'operationId is already in use with different parameters'
            )
          }
          return { webhook: (await replacementPending.promise).webhook }
        }
        const replacement = findCommittedIdempotentRecord(
          args.getSnapshot(),
          callerKey,
          args.input.operationId!,
          acceptedFingerprints
        )
        if (replacement) {
          await args.refreshTarget(replacement.id)
          args.assertNotDisposed()
          const latestReplacement = args.getSnapshot().get(replacement.id)
          if (latestReplacement) {
            return { webhook: args.toView(latestReplacement) }
          }
        }
      }
    }
    if (args.getSnapshot().size >= MAX_OUTBOUND_WEBHOOK_SUBSCRIPTIONS) {
      throw new OutboundWebhookError(
        'limit_exceeded',
        `Maximum outbound webhook subscriptions (${MAX_OUTBOUND_WEBHOOK_SUBSCRIPTIONS}) reached`
      )
    }

    const work = this.executePrepared(args, callerKey, fingerprint, acceptedFingerprints)
    if (!opKey) {
      return work
    }
    this.inFlight.set(opKey, { fingerprint, promise: work })
    return work.finally(() => {
      if (this.inFlight.get(opKey)?.promise === work) {
        this.inFlight.delete(opKey)
      }
    })
  }

  private async executePrepared(
    args: {
      input: OutboundWebhookRegisterInput
      policy: () => WebhookDestinationPolicy
      store: Pick<OutboundWebhookStore, 'sealCredentials'>
      shutdownSignal: AbortSignal
      assertNotDisposed: () => void
      commitPrepared: (prepared: {
        callerKey: string
        fingerprint: string
        acceptedFingerprints: ReadonlySet<string>
        secret: string
        generatedSecret?: string
        sealed: { urlDisplay: string; rawUrlField: StoredField; rawSecretField: StoredField }
      }) => Promise<RegisterResult>
    },
    callerKey: string,
    fingerprint: string,
    acceptedFingerprints: ReadonlySet<string>
  ): Promise<RegisterResult> {
    let releasePermit: (() => void) | null = null
    try {
      releasePermit = await this.semaphore.acquire(0, args.shutdownSignal)
    } catch {
      args.assertNotDisposed()
      throw new OutboundWebhookError('service_disposed', 'Registration aborted')
    }
    try {
      args.assertNotDisposed()
      try {
        await resolveAndValidateWebhookTarget(args.input.url, args.policy(), {
          signal: args.shutdownSignal
        })
      } catch (error) {
        args.assertNotDisposed()
        throw error
      }
      args.assertNotDisposed()
      const credentials = await prepareRegisteredCredentials(
        args.store,
        args.input.url,
        args.input.secret
      )
      return await args.commitPrepared({
        callerKey,
        fingerprint,
        acceptedFingerprints,
        ...credentials
      })
    } finally {
      releasePermit()
    }
  }
}
