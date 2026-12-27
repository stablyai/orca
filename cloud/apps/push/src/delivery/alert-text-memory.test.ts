import { createHash } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import type { CloudDatabase as PushDatabase } from '@orca-cloud/cloud-database/cloud-database'
import type { PushNotification } from '@orca-cloud/push-contract/send-messages'
import type { PushDeviceRegistryStore } from '../devices/device-registry-store.js'
import { FcmClient, type FcmResponse } from '../providers/fcm/fcm-client.js'
import { AlertIdKey } from './alert-id-key.js'
import { AlertTextMemory, TEXT_HOLDER_FIRST_MS } from './alert-text-memory.js'
import {
  cleanupDurablePushFixtures,
  fixture,
  notification,
  pauseAfter,
  durablePushTestDatabaseUrl
} from './durable-push-store.test-fixture.js'
import { DELIVERY_LEASE_MS, DurablePushStore } from './durable-push-store.js'
import { DurablePushWorker } from './durable-push-worker.js'
import { collapseIdFor } from './push-delivery-message.js'
import { PushDispatcher } from './push-dispatcher.js'
import { SWEEP_INTERVAL_MS } from './push-queue-claim.js'
import { watchQueries } from './push-queue-heads.test-fixture.js'

afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  await cleanupDurablePushFixtures()
})

const SECRET = /marmalade|walrus/i
const TABLES = [
  'push_challenges',
  'push_sessions',
  'push_devices',
  'push_dismissed_events',
  'push_events',
  'push_event_recipients',
  'push_delivery_batches'
]
const GENERAL = { title: 'Orca', body: 'New reply. Open Orca to view.' }

const namedIds = (seq: number) => ({
  notificationId: `/home/walrus/${seq}`,
  worktreeId: 'repo::/home/walrus',
  paneKey: 'marmalade-pane',
  executionHost: 'runtime:walrus'
})
const alert = (seq: number, overrides: Partial<PushNotification> = {}): PushNotification => ({
  ...notification(seq),
  title: `Walrus ${seq}`,
  body: `Marmalade ${seq}`,
  ...namedIds(seq),
  ...overrides
})
const words = (seq: number) => ({
  title: `Walrus ${seq}`,
  body: `Marmalade ${seq}`,
  ...namedIds(seq)
})
const dismissal = (seq: number, of: number) =>
  alert(seq, { kind: 'dismiss', notificationId: namedIds(of).notificationId })

type Fixture = Awaited<ReturnType<typeof fixture>>
const instance = (
  { db, clock }: Fixture,
  database: PushDatabase = db,
  texts: AlertTextMemory | undefined = new AlertTextMemory(),
  ids = new AlertIdKey('shared secret')
) => new DurablePushStore(database, clock, database, texts, ids)

it('leaves no word of an alert in any table, statement or log line', async () => {
  const f = await fixture()
  const seen: unknown[] = []
  for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, method).mockImplementation((...line) => void seen.push(line))
  }
  const store = instance(
    f,
    watchQueries(f.db, (sql, params) => seen.push([sql, params]))
  )
  const sent: string[] = []
  const answers: (FcmResponse | Error)[] = []
  const fcm = new FcmClient({
    projectId: 'project',
    now: f.clock,
    accessToken: async () => 'access',
    transport: async ({ body }) => {
      const answer = answers.shift() ?? { status: 200, body: '{}' }
      sent.push(JSON.parse(body).message.data.message)
      if (answer instanceof Error) {
        throw answer
      }
      return answer
    }
  })
  const device = { registrationId: 'phone', platform: 'android', token: 'token', dead: false }
  const devices = { findById: async () => device, markDead: async () => {} }
  const dispatcher = new PushDispatcher({
    devices: devices as unknown as PushDeviceRegistryStore,
    fcm
  })
  const worker = new DurablePushWorker(store, dispatcher, { now: f.clock })
  const readTables = async () => {
    for (const table of TABLES) {
      seen.push(await f.db.query(`SELECT * FROM ${table}`))
    }
  }
  const accept = async (seq: number, overrides?: Partial<PushNotification>) => {
    expect(await store.accept('host', 'phone', alert(seq, overrides), 'request')).toMatchObject({
      status: 'queued'
    })
    await readTables()
  }
  const run = async () => {
    await worker.runDue()
    await readTables()
  }

  await accept(1)
  await run()
  answers.push(
    { status: 500, body: '{"error":{"status":"INTERNAL","message":"Marmalade"}}' },
    new Error('Marmalade')
  )
  await accept(2)
  await run()
  f.advance(10_000)
  await run()
  f.advance(10_000)
  await run()
  answers.push({ status: 400, body: '{"error":{"status":"Bad","message":"Walrus"}}' })
  await accept(3, { source: 'plugin', agentState: null })
  await run()
  await accept(4, { source: 'terminal-bell', agentState: null })
  await accept(5, dismissal(5, 4))
  await run()
  await accept(6)
  f.advance(300_000)
  await store.prune()
  await run()

  // The last send is the dismissal, which says nothing.
  expect(sent).toEqual([1, 2, 2, 2, 3].map((seq) => `Marmalade ${seq}`).concat([undefined!]))
  expect(seen.length).toBeGreaterThan(50)
  expect(JSON.stringify(seen)).toContain('orca_push_delivery_failed')
  expect(JSON.stringify(seen)).not.toMatch(SECRET)
  // Nor a plain hash, which confirms a guess.
  for (const seq of [1, 2, 3, 4, 6]) {
    const { notificationId } = alert(seq)
    const plain = createHash('sha256').update(notificationId!).digest('hex')
    expect(JSON.stringify(seen)).not.toContain(plain)
    expect(JSON.stringify(seen)).not.toContain(collapseIdFor(alert(seq), 'host'))
  }
  expect(store.holdsDueText()).toBe(false)
})

it('leaves an alert to the instance that holds its text, also behind another one and on a retry', async () => {
  const f = await fixture()
  const [first, second] = [instance(f), instance(f)]
  await first.accept('host', 'phone', alert(1))
  f.advance(1)
  await second.accept('host', 'phone', alert(2))
  expect(await second.claim()).toBeNull()
  const one = (await first.claim())!
  expect(one.notification).toMatchObject(words(1))
  await first.finish(one)
  expect(await first.claim()).toBeNull()
  const two = (await second.claim())!
  expect(two.notification).toMatchObject(words(2))
  await second.finish(two, 1000)
  f.advance(1000)
  expect(await first.claim()).toBeNull()
  expect((await second.claim())?.notification).toMatchObject(words(2))
})

it('sends the general text, once and soon, after the holding instance is gone', async () => {
  const f = await fixture()
  await instance(f).accept('host', 'phone', alert(1))
  const other = instance(f)
  f.advance(TEXT_HOLDER_FIRST_MS - 1)
  expect(await other.claim()).toBeNull()
  f.advance(SWEEP_INTERVAL_MS)
  const delivery = (await other.claim())!
  expect(delivery.notification).toMatchObject(GENERAL)
  await other.finish(delivery)
  expect(await other.claim()).toBeNull()

  const crashed = instance(f)
  await crashed.accept('host', 'phone', alert(2))
  await crashed.claim()
  f.advance(DELIVERY_LEASE_MS)
  expect((await other.claim())?.notification).toMatchObject(GENERAL)
})

it('waits for a lost holder once per phone, and loses no old alert to it', async () => {
  const f = await fixture()
  const [holder, other] = [instance(f), instance(f)]
  for (let seq = 1; seq <= 4; seq++) {
    await holder.accept(
      'host',
      'phone',
      alert(seq, { expiresAt: f.clock() + 3 * TEXT_HOLDER_FIRST_MS })
    )
    f.advance(1)
  }
  f.advance(TEXT_HOLDER_FIRST_MS + SWEEP_INTERVAL_MS)
  for (let seq = 1; seq <= 3; seq++) {
    const delivery = (await other.claim())!
    expect(delivery.notification).toMatchObject({ ...GENERAL, notificationSeq: seq })
    await other.finish(delivery)
  }
  // It was only slow, so what is left still goes out with its text.
  expect((await holder.claim())?.notification).toMatchObject(words(4))
})

it('leaves no alert to a holder for longer than it lives', async () => {
  const f = await fixture()
  const expiresAt = f.clock() + TEXT_HOLDER_FIRST_MS - 1
  const [holder, other] = [instance(f), instance(f)]
  await holder.accept('host', 'phone', alert(1, { expiresAt }))
  f.advance(1)
  await holder.accept('host', 'phone', alert(2))
  const short = (await other.claim())!
  expect(short.notification).toMatchObject(GENERAL)
  await other.finish(short)
  // The holder is not late, so it keeps the alert behind.
  expect(await other.claim()).toBeNull()
  expect((await holder.claim())?.notification).toMatchObject(words(2))
})

it('gives a retry back to the instance with the text, not to the one that stepped in', async () => {
  const f = await fixture()
  const [holder, other] = [instance(f), instance(f)]
  await holder.accept('host', 'phone', alert(1))
  f.advance(TEXT_HOLDER_FIRST_MS)
  await other.finish((await other.claim())!, 1000)
  f.advance(1000)
  expect((await holder.claim())?.notification).toMatchObject(words(1))
})

it('respects the holder of a row that moved to the front after the scan', async () => {
  const f = await fixture()
  await instance(f).accept('host', 'phone', alert(1))
  f.advance(1)
  await instance(f, f.db, new AlertTextMemory(0)).accept('host', 'phone', alert(2))
  await f.db.query('UPDATE push_delivery_batches SET runnable_at = NULL')
  await f.db.query(
    'UPDATE push_delivery_batches SET runnable_at = due_at WHERE lease_token IS NULL'
  )
  expect(await instance(f).claim()).toBeNull()
})

it('neither polls nor waits for a retry that is not due, or for an alert that was not saved', async () => {
  const f = await fixture()
  const store = instance(f)
  await store.accept('host', 'phone', alert(1))
  expect(store.holdsDueText()).toBe(true)
  await store.finish((await store.claim())!, 10_000)
  expect(store.holdsDueText()).toBe(false)
  f.advance(10_000)
  expect(store.holdsDueText()).toBe(true)
  await store.finish((await store.claim())!)
  const failing = instance(
    f,
    watchQueries(f.db, (sql) => {
      if (sql.includes('INSERT INTO push_delivery_batches')) {
        throw new Error('save_failed')
      }
    })
  )
  await expect(failing.accept('host', 'phone', alert(2))).rejects.toThrow('save_failed')
  expect(failing.holdsDueText()).toBe(false)
})

it('never lets two instances take the same alert when the wait for its holder ends', async () => {
  const f = await fixture()
  const holder = instance(f)
  await holder.accept('host', 'phone', alert(1))
  f.advance(TEXT_HOLDER_FIRST_MS)
  const claims = await Promise.all([holder.claim(), instance(f).claim(), instance(f).claim()])
  expect(claims.filter(Boolean)).toHaveLength(1)
})

it('sends the general text at once when memory is full', async () => {
  const f = await fixture()
  const full = instance(f, f.db, new AlertTextMemory(0))
  await full.accept('host', 'phone', alert(1))
  expect((await instance(f).claim())?.notification).toMatchObject(GENERAL)
})

it('keeps a text it already holds for a retry when memory is full', async () => {
  const f = await fixture()
  const store = instance(f, f.db, new AlertTextMemory(1))
  await store.accept('host', 'phone', alert(1))
  await store.finish((await store.claim())!, 1000)
  f.advance(1000)
  expect((await store.claim())?.notification).toMatchObject(words(1))
})

// The release that saves the text and hashes it into the fingerprint, under the event ID that the
// recipients still use.
async function acceptedByPreviousRevision(f: Fixture, phone: string): Promise<void> {
  const store = instance(f)
  await store.accept('host', phone, alert(1))
  const [recipient] = await f.db.query('SELECT event_id FROM push_event_recipients')
  await f.db.query("UPDATE push_events SET event_id = ?, fingerprint = 'with-text'", [
    recipient?.event_id
  ])
  await f.db.query('UPDATE push_delivery_batches SET payload_json = ?, lease_token = NULL', [
    JSON.stringify(alert(1))
  ])
}

it('shares events and rows with the previous revision without losing or repeating an alert', async () => {
  const f = await fixture()
  await acceptedByPreviousRevision(f, 'phone-a')
  f.advance(1)
  const store = instance(f)
  for (const phone of ['phone-a', 'phone-b']) {
    expect(await store.accept('host', phone, alert(1))).toMatchObject({ status: 'queued' })
  }
  expect(await store.pendingCount('phone-a')).toBe(1)
  expect(await store.pendingCount('phone-b')).toBe(1)
  // A fingerprint that covered the text would refuse this one.
  const reworded = alert(1, { title: 'Changed', body: 'Changed' })
  expect(await store.accept('host', 'phone-c', reworded)).toMatchObject({ status: 'queued' })

  const old = (await store.claim())!
  expect(old).toMatchObject({ registrationId: 'phone-a', notification: words(1) })
  await store.finish(old, 1000)
  const saved = await f.db.query('SELECT * FROM push_delivery_batches')
  expect(JSON.stringify(saved)).not.toMatch(SECRET)
  f.advance(1000)
  const retried = [await store.claim(), await store.claim(), await store.claim()]
  expect(retried.find((claim) => claim?.registrationId === 'phone-a')).toMatchObject({
    notification: words(1),
    collapseId: collapseIdFor(alert(1), 'host')
  })
})

it('dismisses an alert that the previous revision queued', async () => {
  const f = await fixture()
  await acceptedByPreviousRevision(f, 'phone')
  f.advance(1)
  const store = instance(f)
  await store.accept('host', 'phone', dismissal(2, 1))
  expect((await store.claim())?.notification).toMatchObject({ kind: 'dismiss' })
  expect(await store.pendingCount('phone')).toBe(1)
})

it('dismisses across instances, before and after the alert arrives', async () => {
  const f = await fixture()
  const [first, second] = [instance(f), instance(f)]
  await first.accept('host', 'phone', alert(1))
  await first.accept('host', 'phone', alert(2))
  f.advance(1)
  await second.accept('host', 'phone', dismissal(3, 1))
  const kept = (await first.claim())!
  expect(kept.notification).toMatchObject(words(2))
  await first.finish(kept)
  const sent = (await second.claim())!
  expect(sent.notification).toMatchObject({
    kind: 'dismiss',
    notificationId: namedIds(1).notificationId
  })
  await second.finish(sent)
  await first.accept('host', 'late-phone', alert(1))
  expect(await first.pendingCount('late-phone')).toBe(0)
  // One that was being sent when it was dismissed is not sent again.
  await first.accept('host', 'phone', alert(4))
  const sending = (await first.claim())!
  await second.accept('host', 'phone', dismissal(5, 4))
  await first.finish(sending, 1000)
  f.advance(1000)
  const last = (await second.claim())!
  expect(last.notification.kind).toBe('dismiss')
  await second.finish(last)
  expect(await first.claim()).toBeNull()
  expect(await first.pendingCount('phone')).toBe(0)
})

it('replaces the alert on the phone when another instance sends it again', async () => {
  const f = await fixture()
  const holder = instance(f)
  await holder.accept('host', 'phone', alert(1))
  await holder.accept('host', 'other-phone', dismissal(2, 9))
  await holder.claim()
  await holder.claim()
  f.advance(DELIVERY_LEASE_MS)
  const requests: string[] = []
  const fcm = new FcmClient({
    projectId: 'project',
    now: f.clock,
    accessToken: async () => 'access',
    transport: async ({ body }) => {
      requests.push(body)
      return { status: 200, body: '{}' }
    }
  })
  const device = { registrationId: 'phone', platform: 'android', token: 'token', dead: false }
  const devices = { findById: async () => device } as unknown as PushDeviceRegistryStore
  const other = instance(f)
  await new DurablePushWorker(other, new PushDispatcher({ devices, fcm }), {
    now: f.clock
  }).runDue()
  // The dismissal has nothing left to name, so only the alert goes out.
  expect(requests).toHaveLength(1)
  const { data } = JSON.parse(requests[0]!).message
  expect(data).toMatchObject({
    title: 'Orca',
    message: GENERAL.body,
    tag: collapseIdFor(alert(1), 'host')
  })
  expect(JSON.stringify(data)).not.toMatch(SECRET)
  expect(await other.pendingCount('phone')).toBe(0)
  expect(await other.pendingCount('other-phone')).toBe(0)
})

it('falls back to its own ID for a row sealed under another secret', async () => {
  const f = await fixture()
  await instance(f, f.db, undefined, new AlertIdKey('earlier secret')).accept(
    'host',
    'phone',
    alert(1)
  )
  f.advance(TEXT_HOLDER_FIRST_MS)
  expect((await instance(f).claim())?.notification).toMatchObject(GENERAL)
})

it('waits on shutdown for the alerts it holds', async () => {
  const f = await fixture()
  const store = instance(f)
  const sendOnce = vi.fn(async (_queued: unknown) => ({ status: 'sent' as const }))
  const worker = new DurablePushWorker(store, { sendOnce } as unknown as PushDispatcher, {
    now: f.clock
  })
  worker.start()
  await store.accept('host', 'phone', alert(1))
  await worker.stop()
  expect(sendOnce).toHaveBeenCalledOnce()
  expect(sendOnce.mock.calls[0]?.[0]).toMatchObject({ notification: words(1) })
})

it('leaves no row to itself after shutdown', async () => {
  const f = await fixture()
  const [store, other] = [instance(f), instance(f)]
  const worker = new DurablePushWorker(store, {} as PushDispatcher, { now: f.clock })
  await store.accept('host', 'phone-a', alert(1))
  const running = (await store.claim())!
  await store.accept('host', 'phone-b', alert(2))
  await worker.stop()
  expect((await other.claim())?.registrationId).toBe('phone-b')
  await store.finish(running, 1000)
  await store.accept('host', 'phone-c', alert(3))
  f.advance(1000)
  const left = [await other.claim(), await other.claim()].map((claim) => claim?.registrationId)
  expect(left.sort()).toEqual(['phone-a', 'phone-c'])
})

it.skipIf(!durablePushTestDatabaseUrl)(
  'frees a retry that was being saved at shutdown, while another send still runs',
  async () => {
    const f = await fixture({ poolMax: 6 })
    const saving = pauseAfter(f.db, 'UPDATE push_delivery_batches SET payload_json')
    const store = instance(f, saving.wrapped)
    const hanging = Promise.withResolvers<{ status: 'sent' }>()
    const sendOnce = async ({ registrationId }: { registrationId: string }) =>
      registrationId === 'phone-a'
        ? { status: 'error', retryable: true, reason: 'busy' }
        : await hanging.promise
    const worker = new DurablePushWorker(store, { sendOnce } as unknown as PushDispatcher, {
      now: f.clock
    })
    await store.accept('host', 'phone-a', alert(1))
    await store.accept('host', 'phone-b', alert(2))
    const run = worker.runDue()
    await saving.atCandidate
    const released = vi.spyOn(store, 'releaseTexts')
    const stopped = worker.stop()
    await released.mock.results[0]?.value
    saving.release()
    f.advance(3_000)
    await vi.waitFor(async () =>
      expect((await instance(f).claim())?.registrationId).toBe('phone-a')
    )
    hanging.resolve({ status: 'sent' })
    await Promise.all([run, stopped])
  }
)
