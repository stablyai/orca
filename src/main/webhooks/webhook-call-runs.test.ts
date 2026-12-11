import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AutomationRunEvent } from '../../shared/automation-event-triggers'
import type { ConnectorDelivery } from '../../shared/connectors/connector-cloud-contract'
import { webhookActorId, webhookRuleId } from '../../shared/connector-webhook-contract'
import type { WebhookEnvelope } from '../../shared/connector-webhook-routes'
import type { EventStartGate } from '../automations/automation-trigger-runs'
import type { ConnectorResult } from '../connector-cloud/connector-cloud-request'
import { WebhookCallRuns } from './webhook-call-runs'
import { webhookCloudCalls, type WebhookCloudCalls } from './webhook-cloud-routes'
import { WebhookHostLedger } from './webhook-host-ledger'

type TriggerDelivery = Extract<ConnectorDelivery, { kind: 'trigger' }>
type StartResult = Awaited<NonNullable<ReturnType<WebhookCloudCalls['start']>>>

const HOOK_ID = 'wh_1234567890abcdef'
const CALL_ID = 'call_1234567890abcdefghij'
const NOW = Date.UTC(2026, 11, 10, 9)

const ENVELOPE: WebhookEnvelope = {
  receivedAt: NOW,
  contentType: 'application/json',
  headers: {},
  body: { kind: 'json', value: { ok: true } },
  truncated: false
}

const DELIVERY: TriggerDelivery = {
  deliveryId: 'del-1',
  expiresAt: NOW + 60_000,
  conversation: { source: 'webhook', externalId: HOOK_ID },
  kind: 'trigger',
  automationId: 'auto-1',
  triggerId: webhookRuleId(HOOK_ID),
  botId: 'bot-1',
  event: {
    key: CALL_ID,
    actorId: webhookActorId(HOOK_ID),
    occurredAt: NOW,
    webhook: { callId: CALL_ID, epoch: 1 }
  }
}

const EVENT: AutomationRunEvent = {
  triggerId: webhookRuleId(HOOK_ID),
  source: 'webhook',
  event: 'call',
  key: CALL_ID,
  occurredAt: NOW
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve()
  }
}

describe('WebhookCallRuns stop lifecycle', () => {
  const dirs: string[] = []

  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  function createLedger(): WebhookHostLedger {
    const dir = mkdtempSync(join(tmpdir(), 'orca-webhook-call-runs-'))
    dirs.push(dir)
    return new WebhookHostLedger(dir, () => 'acct-1', () => new Set())
  }

  it('does not arm a retry timer when an in-flight envelope settles after stop', async () => {
    const ledger = createLedger()
    const envelopeReq = deferred<ConnectorResult<WebhookEnvelope> | null>()
    const cloud: WebhookCloudCalls = {
      ...webhookCloudCalls(() => null),
      envelope: () => envelopeReq.promise
    }
    const timers: Array<{ run: () => void; delayMs: number }> = []
    const runs = new WebhookCallRuns({
      ledger,
      cloud,
      automations: () => [],
      runs: () => [],
      botFolder: () => null,
      runForEvent: vi.fn(async () => null),
      now: () => NOW,
      setTimer: (run, delayMs) => {
        timers.push({ run, delayMs })
        return () => {}
      }
    })

    expect(runs.receive(DELIVERY, EVENT)).toBe(true)
    runs.stop()
    envelopeReq.resolve(null)
    await flushMicrotasks()

    expect(timers).toHaveLength(0)
  })

  it('skips launching after stop when an envelope resolves and resumes later', async () => {
    const ledger = createLedger()
    const envelopeReq = deferred<ConnectorResult<WebhookEnvelope> | null>()
    let envelopeCalls = 0
    const cloud: WebhookCloudCalls = {
      ...webhookCloudCalls(() => null),
      envelope: () => {
        envelopeCalls += 1
        return envelopeCalls === 1
          ? envelopeReq.promise
          : Promise.resolve({ ok: true, value: ENVELOPE })
      }
    }
    const runForEvent = vi.fn(async () => null)
    const timers: Array<{ run: () => void; delayMs: number }> = []
    const runs = new WebhookCallRuns({
      ledger,
      cloud,
      automations: () => [],
      runs: () => [],
      botFolder: () => null,
      runForEvent,
      now: () => NOW,
      setTimer: (run, delayMs) => {
        timers.push({ run, delayMs })
        return () => {}
      }
    })

    expect(runs.receive(DELIVERY, EVENT)).toBe(true)
    runs.stop()
    envelopeReq.resolve({ ok: true, value: ENVELOPE })
    await flushMicrotasks()

    expect(runForEvent).not.toHaveBeenCalled()
    expect(timers).toHaveLength(0)
    expect(ledger.call(CALL_ID)?.state).toBe('received')

    runs.resume()
    expect(timers).toHaveLength(1)
    timers[0].run()
    await flushMicrotasks()

    expect(runForEvent).toHaveBeenCalledTimes(1)
  })

  it('does not arm a retry timer when cloud.start holds capacity after stop', async () => {
    const ledger = createLedger()
    const startReq = deferred<StartResult | null>()
    const cloud: WebhookCloudCalls = {
      ...webhookCloudCalls(() => null),
      envelope: () => Promise.resolve({ ok: true, value: ENVELOPE }),
      start: () => startReq.promise
    }
    const timers: Array<{ run: () => void; delayMs: number }> = []
    const runs = new WebhookCallRuns({
      ledger,
      cloud,
      automations: () => [],
      runs: () => [],
      botFolder: () => null,
      runForEvent: async (
        _automationId: string,
        _event: AutomationRunEvent,
        gate: EventStartGate
      ) => {
        await gate.reserve()
        return null
      },
      now: () => NOW,
      setTimer: (run, delayMs) => {
        timers.push({ run, delayMs })
        return () => {}
      }
    })

    expect(runs.receive(DELIVERY, EVENT)).toBe(true)
    await flushMicrotasks()
    runs.stop()
    startReq.resolve({ ok: true, value: { started: false, retryAt: NOW + 30_000 } })
    await flushMicrotasks()

    expect(timers).toHaveLength(0)
  })
})
