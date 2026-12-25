import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ConnectorAck } from '../../shared/connectors/connector-cloud-contract'
import { ConnectorDeliveryAcks } from '../connector-cloud/connector-delivery-acks'
import { fakeMachine, fakeSeam } from '../connector-cloud/fake-connector-seam.test-fixture'
import { WebhookCallEnds } from './webhook-call-ends'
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

it('tells the cloud of each call that ended without a run, by its delivery and a word alone', async () => {
  const { ledger, sent, end, hello } = launch()
  hello()
  end('nobody', 'refused')
  end('late', 'waiting_capacity', 'missed')
  end('off', 'unavailable')
  // The run it joined ends later, which is no news to the cloud.
  end('joined', 'folded', 'completed')
  end('ran', 'started', 'unavailable')
  end('waits', 'waiting_capacity')
  await vi.waitFor(() => expect(sent).toHaveLength(4))
  expect(sent).toEqual([
    said('nobody', 'refused'),
    said('late', 'missed'),
    said('off', 'unavailable'),
    said('joined', 'folded')
  ])
  expect(ledger.calls().filter((call) => call.over)).toEqual([])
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

it('drops calls past retention for an account that signs in after the start', async () => {
  const day = 24 * 60 * 60 * 1000
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: day })
  const before = launch(false)
  before.end('old', 'refused')
  vi.setSystemTime(5 * day)
  before.end('recent', 'refused')

  vi.setSystemTime(9 * day)
  let account: string | null = null
  const service = new WebhookHostService({
    userDataPath: folder,
    account: () => account,
    cloud: () => null,
    automations: { list: () => [], runs: () => [], setTriggers: () => {}, remove: () => {} },
    botFolder: () => null,
    botFolders: () => [],
    botExists: () => false,
    newerAgentBotIds: () => new Set(),
    bot: () => undefined,
    notifyOwner: () => {},
    runForEvent: async () => null
  })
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
