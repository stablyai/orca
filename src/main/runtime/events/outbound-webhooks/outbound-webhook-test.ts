import { randomUUID } from 'node:crypto'
import type { OutboundWebhookTestResult } from '#shared/outbound-webhooks/outbound-webhook-types'
import type { OutboundWebhookDeliveryEngine } from './outbound-webhook-delivery'
import { raceWithTimeout } from './outbound-webhook-http-client'
import { buildSyntheticTestEvent, requireTestableRecord } from './outbound-webhook-mutations'
import type { OutboundWebhookStore } from './outbound-webhook-store'

/** Runs one synthetic webhook test under a single unified cancellation handle and end-to-end deadline. */
export async function runSyntheticWebhookTest(args: {
  id: string
  callerDeviceId: string | null
  hostId: string
  attemptTimeoutMs: number
  now: () => number
  store: OutboundWebhookStore
  delivery: OutboundWebhookDeliveryEngine
  isFenced: (id: string) => boolean
  assertNotDisposed: () => void
  ensureStructureLoaded: () => Promise<void>
  unsealRecordIfNeeded: (id: string) => Promise<void>
}): Promise<OutboundWebhookTestResult> {
  args.assertNotDisposed()
  const deadlineAt = args.now() + args.attemptTimeoutMs
  const eventId = `evt_${randomUUID().replace(/-/g, '')}`
  const handle = args.delivery.beginTest(args.id, args.callerDeviceId)
  const failure = (error: string | null): OutboundWebhookTestResult => ({
    delivered: false,
    status: null,
    error,
    eventId
  })
  try {
    const loadOutcome = await raceWithTimeout(
      args.ensureStructureLoaded(),
      deadlineAt - args.now(),
      handle.signal
    )
    if (loadOutcome === 'timeout') {
      return failure('timeout')
    }
    if (loadOutcome === 'aborted') {
      return failure(handle.abortResult().error)
    }
    args.assertNotDisposed()
    args.store.assertReadable()
    const initialRecord = args.store.getCommittedSnapshot().get(args.id)
    let expectedGeneration = initialRecord?.generation ?? null
    if (initialRecord && !initialRecord.revoked && !args.isFenced(initialRecord.id)) {
      const unsealOutcome = await raceWithTimeout(
        args.unsealRecordIfNeeded(args.id),
        deadlineAt - args.now(),
        handle.signal
      )
      if (unsealOutcome === 'timeout') {
        return failure('timeout')
      }
      if (unsealOutcome === 'aborted') {
        return failure(handle.abortResult().error)
      }
      const live = args.store.getCommittedSnapshot().get(args.id)
      if (!live || live.generation !== expectedGeneration) {
        return failure('aborted')
      }
      expectedGeneration = live.generation
    }
    args.assertNotDisposed()
    args.store.assertReadable()
    const record = requireTestableRecord(
      args.store.getCommittedSnapshot(),
      args.id,
      args.store.isAclDegraded(),
      args.isFenced
    )
    if (expectedGeneration !== null && record.generation !== expectedGeneration) {
      return failure('aborted')
    }
    const remainingMs = deadlineAt - args.now()
    if (remainingMs <= 0) {
      return failure('timeout')
    }
    const synthetic = buildSyntheticTestEvent(record, args.hostId, eventId, args.now())
    const result = await args.delivery.deliverTest({
      handle,
      subscriptionId: record.id,
      expectedGeneration: record.generation,
      eventId,
      rawBody: JSON.stringify(synthetic),
      callerDeviceId: args.callerDeviceId,
      timeoutMs: remainingMs
    })
    return { delivered: result.ok, status: result.status, error: result.error, eventId }
  } finally {
    handle.release()
  }
}
