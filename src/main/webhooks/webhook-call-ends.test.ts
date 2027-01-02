import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ConnectorAck } from '#shared/connectors/connector-cloud-contract'
import { DeliverAgainError } from '#shared/connectors/deliver-again-error'
import { runForEvent } from '../automations/automation-trigger-runs'
import { ConnectorDeliveryAcks } from '../connector-cloud/connector-delivery-acks'
import { fakeMachine, fakeSeam } from '../connector-cloud/fake-connector-seam.test-fixture'
import { WebhookCallEnds } from './webhook-call-ends'
import { webhookCloudCalls, type WebhookCloudCalls } from './webhook-cloud-routes'
import { WebhookHostLedger, type LedgerCallState } from './webhook-host-ledger'
import { StoredLedger } from './webhook-host-ledger-schemas'
import { WebhookHostService } from './webhook-host-service'

const callId = (name: string) => `call_${name.padEnd(20, '0')}`

let folder: string
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'orca-webhook-ends-'))
})
afterEach(() => {
  vi.useRealTimers()
  rmSync(folder, { recursive: true, force: true })
})

const callsOnDisk = () =>
  StoredLedger.parse(JSON.parse(readFileSync(join(folder, 'webhook-host.json'), 'utf8'))).calls

/** The calls the file still says the cloud must hear of. */
function owedOnDisk(): string[] {
  return callsOnDisk()
    .filter((call) => call.over)
    .map((call) => call.callId)
}

/** One process's ledger and connection over the same folder; `sent` is what the cloud took. */
function launch(cloudTakes = true, account = () => 'ada') {
  const ledger = new WebhookHostLedger(folder, account, () => new Set())
  const ends = new WebhookCallEnds(ledger)
  const sent: ConnectorAck[] = []
  const seam = fakeSeam()
  const acks = new ConnectorDeliveryAcks({
    seam: seam.seam,
    host: fakeMachine(() => seam).conversationHost(),
    machine: fakeMachine(() => seam),
    send: async (batch) => {
      if (!cloudTakes) {
        return { ok: false, status: null, error: null, retryAfterMs: null }
      }
      sent.push(...batch)
      return null
    },
    helloRev: () => 1,
    random: () => 0.5,
    signal: new AbortController().signal
  })
  const end = (name: string, ...states: LedgerCallState[]) => {
    ledger.receive(
      {
        callId: callId(name),
        hookId: 'wh_aaaaaaaaaaaaaaaa',
        automationId: 'a1',
        triggerId: 'wh-wh_aaaaaaaaaaaaaaaa',
        deliveryId: `delivery-${name}`,
        occurredAt: Date.now(),
        epoch: 1
      },
      1
    )
    for (const state of states) {
      ledger.update(callId(name), { state }, 2)
    }
  }
  return { ledger, acks, sent, end, hello: () => ends.reportTo(acks.webhookEnded) }
}

const said = (name: string, how: string) => ({
  deliveryId: `delivery-${name}`,
  step: 'done',
  result: { outcome: 'refused', reason: `call_${how}` }
})

const host = (account: () => string | null, routes?: WebhookCloudCalls) =>
  new WebhookHostService({
    userDataPath: folder,
    account,
    cloud: () => null,
    routes,
    automations: { list: () => [], runs: () => [], setTriggers: () => {}, remove: () => {} },
    botFolder: () => null,
    botFolders: () => [],
    botExists: () => false,
    newerAgentBotIds: () => new Set(),
    bot: () => undefined,
    notifyOwner: () => {},
    runForEvent: async () => null
  })

it('says it again after a restart until the cloud has taken it', async () => {
  const before = launch(false)
  before.hello()
  before.end('nobody', 'refused')
  before.acks.stop()

  const after = launch()
  after.hello()
  // A second hello before the answer adds nothing.
  after.hello()
  await vi.waitFor(() => expect(after.ledger.call(callId('nobody'))?.over).toBeUndefined())
  after.hello()
  await Promise.resolve()
  expect(after.sent).toEqual([said('nobody', 'refused')])

  // It quits before a save: the next start says it once more, and none after a save.
  const again = launch()
  again.hello()
  await vi.waitFor(() => expect(again.ledger.call(callId('nobody'))?.over).toBeUndefined())
  again.hello()
  await Promise.resolve()
  expect(again.sent).toEqual([said('nobody', 'refused')])
  again.end('other')

  const later = launch()
  later.hello()
  await Promise.resolve()
  expect(later.sent).toEqual([])
})

it('saves what the cloud confirmed with the next save, not one of its own', async () => {
  const { ledger, end, hello } = launch()
  hello()
  end('first', 'refused')
  await vi.waitFor(() => expect(ledger.call(callId('first'))?.over).toBeUndefined())
  await new Promise(setImmediate)
  expect(owedOnDisk()).toEqual([callId('first')])

  end('second')
  expect(owedOnDisk()).toEqual([])
})

it("leaves an account's file alone when another signs in before its confirmed end is saved", async () => {
  let account = 'ada'
  const { ledger, end, hello } = launch(true, () => account)
  hello()
  end('nobody', 'refused')
  await vi.waitFor(() => expect(ledger.call(callId('nobody'))?.over).toBeUndefined())
  account = 'grace'
  ledger.prune(2, () => false)
  account = 'ada'
  // Read from its file again, so that end is said once more.
  expect(ledger.calls()).toMatchObject([{ callId: callId('nobody'), over: 'refused' }])
})

// The new owner of a bot would read what was sent to the old one.
it('writes nothing of a call once another account signed in while it was starting', async () => {
  const home = join(folder, 'scout')
  const webhook = { id: 'wh-wh_aaaaaaaaaaaaaaaa', source: 'webhook', event: 'call' } as const
  /** With `late`, it changes while the call is read, and the call is too old to start. */
  const started = async (next: string, late = false) => {
    let account = 'ada'
    const before = launch(false, () => account)
    before.end(late ? `${next}late` : next)
    const reserved = vi.fn()
    const written = vi.fn(async () => ({ status: 'pending' }))
    const routes: WebhookCloudCalls = {
      ...webhookCloudCalls(() => null),
      envelope: async () => {
        account = late ? next : account
        return {
          ok: true,
          value: {
            receivedAt: 1,
            contentType: null,
            headers: {},
            body: { kind: 'text', value: 'sent to ada' },
            truncated: false
          }
        }
      },
      start: async () => {
        account = next
        return { ok: true, value: { started: true } }
      }
    }
    const service = new WebhookHostService({
      userDataPath: folder,
      account: () => account,
      cloud: () => null,
      routes,
      automations: {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the rule and the bot are read
        list: () => [{ id: 'a1', on: [webhook], bot: { botId: 'scout' } } as never],
        runs: () => [],
        setTriggers: () => {},
        remove: () => {}
      },
      botFolder: () => home,
      botFolders: () => [],
      botExists: () => true,
      newerAgentBotIds: () => new Set(),
      bot: () => undefined,
      notifyOwner: () => {},
      runForEvent: async (id, event, gate) => {
        if (late) {
          const rule = { ...webhook, id: event.triggerId }
          const automation = { id, enabled: true, createdAt: 0, missedRunGraceMinutes: 0 }
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a missed event uses only these
          const context = {
            store: {
              listAutomations: () => [{ ...automation, on: [rule] }],
              listAutomationRuns: () => [],
              parts: { automations: { leavesWithBot: () => false } }
            },
            runs: { repeatSkip: async () => null, createRun: written, updateRun: written },
            inLane: (_id: string, run: () => Promise<unknown>) => run()
          } as unknown as Parameters<typeof runForEvent>[0]
          const old = { ...event, occurredAt: event.occurredAt - 86_400_000 }
          await runForEvent(context, id, old, gate).catch(reserved)
          reserved(written.mock.calls.length)
          return null
        }
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a webhook's gate reads nothing of it
        reserved(await gate.reserve({} as never).catch((error: unknown) => error))
        return null
      }
    })
    await service.start()
    await vi.waitFor(() => expect(reserved).toHaveBeenCalled())
    service.stop()
    return reserved.mock.calls[0]?.[0]
  }
  expect(await started('lea')).toBeInstanceOf(DeliverAgainError)
  expect(existsSync(home)).toBe(false)
  expect(await started('lea', true)).toBeInstanceOf(DeliverAgainError)
  expect(await started('ada', true)).toBeGreaterThan(0)
  expect(await started('ada')).toMatchObject({ event: { text: 'sent to ada' } })
  expect(existsSync(home)).toBe(true)
})

it('drops calls past retention for an account that signs in after the start', async () => {
  const day = 24 * 60 * 60 * 1000
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: day })
  const before = launch(false)
  before.end('old', 'refused')
  vi.setSystemTime(5 * day)
  before.end('recent', 'refused')

  vi.setSystemTime(9 * day)
  let account: string | null = null
  const service = host(() => account)
  await service.start()
  account = 'ada'
  const { acks, sent } = launch()
  service.helloAnswered({}, acks.webhookEnded)
  await vi.waitFor(() => expect(sent).toEqual([said('recent', 'refused')]))
  expect(callsOnDisk().map((call) => call.callId)).toEqual([callId('recent')])

  // The minute sweep runs from here on, without a restart.
  vi.setSystemTime(13 * day)
  vi.advanceTimersByTime(60_000)
  expect(callsOnDisk()).toEqual([])
  service.stop()
})

it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
  'keeps calls while the ledger cannot be read, and catches up once it can',
  async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: 1000 })
    const file = join(folder, 'webhook-host.json')
    const before = launch(false)
    before.end('waiting')
    before.end('ended', 'refused')
    chmodSync(file, 0o000)

    const offered: string[] = []
    let account: string | null = null
    const service = host(() => account, {
      ...webhookCloudCalls(() => null),
      envelope: (id) => {
        offered.push(id)
        return null
      }
    })
    await service.start()
    // Signing in only now is the harder case: the start's pass saw no ledger to read.
    account = 'ada'
    const { acks, sent } = launch()
    service.helloAnswered({}, acks.webhookEnded)
    const triggerId = 'wh-wh_aaaaaaaaaaaaaaaa'
    const event = { key: callId('new'), occurredAt: Date.now() }
    const receive = () =>
      service.receive(
        {
          kind: 'trigger',
          deliveryId: 'delivery-new',
          expiresAt: Date.now() + 60_000,
          conversation: { source: 'webhook', externalId: 'new' },
          automationId: 'a1',
          triggerId,
          botId: 'bot',
          event: {
            ...event,
            actorId: 'webhook:wh_aaaaaaaaaaaaaaaa',
            webhook: { callId: callId('new'), epoch: 1 }
          }
        },
        { ...event, triggerId, source: 'webhook', event: 'call' }
      )
    expect(receive).toThrow(DeliverAgainError)

    chmodSync(file, 0o600)
    expect(receive()).toBe(true)
    expect(callsOnDisk().map((call) => call.callId)).toEqual(
      ['waiting', 'ended', 'new'].map(callId)
    )
    // The next minute pass does what the start could not.
    vi.advanceTimersByTime(60_000)
    await vi.waitFor(() => expect(sent).toEqual([said('ended', 'refused')]))
    await vi.waitFor(() => expect(offered).toContain(callId('waiting')))
    service.stop()
  }
)
