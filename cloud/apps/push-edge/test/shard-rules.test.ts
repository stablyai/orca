import { expect, it } from 'vitest'
import { PUSH_LIMITS } from '@orca-cloud/push-contract/push-limits'
import type { PushNotification } from '@orca-cloud/push-contract/send-messages'
import { acceptAlert, MAX_QUEUED_PER_HOST } from '../src/accept-alert'
import { askShard } from '../src/ask-shard'
import {
  CHANGES_PER_ROW,
  decodeChanges,
  decodeSnapshot,
  encodeChanges,
  encodeSnapshot
} from '../src/shard-encoding'
import { PhoneLanes } from '../src/phone-lanes'
import { ShardDevices } from '../src/shard-devices'
import { SavedIds } from '../src/saved-ids'
import { ShardState, type ShardChange } from '../src/shard-state'
import type { DeviceChange } from '../src/shard-storage'

const IDS = new SavedIds('a secret of the push edge tests, 32+')
const HOST = 'Ab3_-xYz01234567'
const notification = (seq: number, more: Partial<PushNotification> = {}): PushNotification => ({
  notificationId: `id-${seq}`,
  notificationEpoch: 'epoch',
  notificationSeq: seq,
  source: 'agent-task-complete',
  agentState: 'finished',
  title: 'Done',
  body: '',
  ...more
})

function shard() {
  const log: string[] = []
  const state = new ShardState()
  const clock = { now: 1_800_000_000_000 }
  let order = 0
  const accept = (
    seq: number,
    more: Partial<PushNotification> = {},
    options: { phone?: string; hint?: string; host?: string; sending?: string } = {}
  ) =>
    acceptAlert(
      state,
      {
        ids: IDS,
        host: options.host ?? HOST,
        registrationId: options.phone ?? 'phone',
        notification: notification(seq, more),
        hint: options.hint,
        now: clock.now,
        order: ++order,
        isSending: (id) => id === options.sending
      },
      (change: ShardChange) => {
        state.apply(change)
        log.push(JSON.stringify(change))
      }
    )
  // What a restart rebuilds, from the log alone or from a snapshot.
  const replayed = () => {
    const copy = new ShardState()
    for (const change of log) {
      copy.apply(JSON.parse(change) as ShardChange)
    }
    return copy
  }
  const queued = (from = state) =>
    [...from.queue.values()].map((alert) => alert.notification.notificationSeq)
  return { state, clock, accept, replayed, queued }
}

it('queues an alert once per phone, and refuses another alert under the same number', () => {
  const { accept, queued, replayed } = shard()
  for (const phone of ['a', 'b', 'a', 'b']) {
    expect(accept(1, {}, { phone })).toEqual({ registrationId: phone, status: 'queued' })
  }
  expect(accept(1, { source: 'terminal-bell' }, { phone: 'c' }).status).toBe('error')
  expect(queued()).toEqual([1, 1])
  expect(queued(replayed())).toEqual([1, 1])
})

it('limits a host to its quota per kind over any 15 minutes, before and after a restart', () => {
  const { accept, clock, replayed } = shard()
  for (let seq = 1; seq <= PUSH_LIMITS.hostEventsPerWindow; seq++) {
    expect(accept(seq).status).toBe('queued')
  }
  expect(accept(301).status).toBe('rate_limited')
  expect(accept(301, {}, { host: 'Zb3_-xYz01234567' }).status).toBe('queued')
  expect(accept(302, { kind: 'dismiss' }).status).toBe('queued')
  expect(accept(1, {}, { phone: 'second' }).status).toBe('queued')
  expect(replayed().recentEvents(HOST, 'alert', clock.now)).toBe(300)
  clock.now += PUSH_LIMITS.eventQuotaWindowMs
  expect(accept(301).status).toBe('queued')
})

it('forgets an event with its quota, long after a host would repeat it', () => {
  const { accept, clock, state } = shard()
  accept(1)
  accept(2, { kind: 'dismiss' })
  clock.now += PUSH_LIMITS.eventQuotaWindowMs - 1
  state.forgetOld(clock.now)
  expect(accept(1, { source: 'terminal-bell' }).status).toBe('error')
  clock.now += 1
  state.forgetOld(clock.now)
  expect([...state.snapshot()]).toMatchObject([{ events: [], dismissals: [] }])
})

it('saves an alert once for all its phones, without its text or IDs', () => {
  const { state } = shard()
  const changes: ShardChange[] = []
  const shared = notification(1, {
    notificationId: 'agent:secret-folder',
    title: 'secret title',
    body: 'secret reply',
    worktreeId: 'repo::/secret-folder',
    paneKey: 'secret-pane',
    executionHost: 'runtime:secret-server'
  })
  for (const registrationId of ['a', 'b', 'c']) {
    const input = { ids: IDS, host: HOST, registrationId, notification: shared, hint: 'request' }
    acceptAlert(state, { ...input, now: 0, order: 1, isSending: () => false }, (change) => {
      state.apply(change)
      changes.push(change)
    })
  }
  const [row] = encodeChanges(changes, IDS)
  const general = 'New reply. Open Orca to view.'
  expect(row!.split(general)).toHaveLength(2)
  expect(row).not.toContain('secret')
  const restored = decodeChanges(row!, IDS).filter((change) => change.t === 'queue')
  expect(restored).toHaveLength(3)
  for (const { alert } of restored) {
    const { notification: kept, ...rest } = alert
    const { notification: _held, ...before } = state.queue.get(alert.id)!
    expect(rest).toEqual({ ...before, general: true })
    expect(kept).toEqual({
      notificationEpoch: 'epoch',
      notificationSeq: 1,
      source: 'agent-task-complete',
      agentState: 'finished',
      title: 'Orca',
      body: general
    })
  }
  const [snapshot] = state.snapshot()
  const stored = encodeSnapshot(snapshot!, IDS)
  expect(stored.split(general)).toHaveLength(2)
  expect(stored).not.toContain('secret')
  // Nor the hash the provider gets, which anyone can compute from a guess at the ID.
  const { collapseId } = [...state.queue.values()][0]!
  expect(row).not.toContain(collapseId)
  expect(stored).not.toContain(collapseId)
  // Saving a restored alert again changes nothing.
  const again = encodeSnapshot(decodeSnapshot(stored, IDS), IDS)
  expect(JSON.parse(again)).toEqual(JSON.parse(stored))
  // A hash of the text would confirm a guess at it.
  const other = new ShardState()
  const input = {
    ids: IDS,
    host: HOST,
    registrationId: 'a',
    now: 0,
    order: 1,
    isSending: () => false
  }
  acceptAlert(other, { ...input, notification: { ...shared, body: 'other' } }, (change) =>
    other.apply(change)
  )
  expect([...other.events.values()][0]!.print).toBe([...state.events.values()][0]!.print)
})

it('without the secret, saved IDs confirm no guess', () => {
  const guess = [HOST, 'epoch', 'agent:secret-folder']
  expect(new SavedIds('b'.repeat(32)).hash(guess)).not.toBe(IDS.hash(guess))
  const id = 'ab'.repeat(32)
  expect(IDS.mask(id, 'one')).not.toBe(IDS.mask(id, 'two'))
  expect(IDS.unmask(IDS.mask(id, 'one'), 'one')).toBe(id)
})

it('loads an alert saved before IDs were masked', () => {
  const { accept, state } = shard()
  accept(1)
  const [alert] = state.queue.values()
  const change = { t: 'queue', alert: { ...alert, notification: 0 } }
  const body = JSON.stringify({ notifications: [notification(1)], changes: [change] })
  expect(decodeChanges(body, IDS)).toMatchObject([{ alert: { collapseId: alert!.collapseId } }])
})

it('splits a large commit over rows', () => {
  const change: ShardChange = { t: 'done', id: 'x' }
  const rows = encodeChanges(
    Array.from({ length: CHANGES_PER_ROW * 2 + 1 }, () => change),
    IDS
  )
  expect(rows.map((row) => decodeChanges(row, IDS).length)).toEqual([
    CHANGES_PER_ROW,
    CHANGES_PER_ROW,
    1
  ])
})

it('a dismissal removes a queued alert, follows one being sent, and stops a late one', () => {
  const { accept, queued, state } = shard()
  accept(1, { notificationId: 'x' })
  accept(2, { notificationId: 'x' })
  const [first] = state.queue.values()
  expect(accept(3, { notificationId: 'x', kind: 'dismiss' }, { sending: first!.id }).status).toBe(
    'queued'
  )
  expect(queued()).toEqual([1, 3])
  expect(accept(2, { notificationId: 'x' }, { phone: 'other' }).status).toBe('queued')
  expect(queued()).toEqual([1, 3])
  expect(accept(4, { notificationId: 'x' }).status).toBe('queued')
  expect(queued()).toEqual([1, 3, 4])
})

it('answers a repeat with the same receipt, only when asked', () => {
  const { accept } = shard()
  const { receiptId } = accept(1, {}, { hint: 'request' })
  expect(receiptId).toMatch(/^[0-9a-f-]{36}$/)
  expect(accept(1, {}, { hint: 'request' }).receiptId).toBe(receiptId)
  expect(accept(1).receiptId).toBeUndefined()
  expect(accept(2, { source: 'terminal-bell' }, { hint: 'request' }).receiptId).toBeUndefined()
})

it('sends the earliest due alert first, so a postponed one does not hold back the rest', () => {
  const { accept, state } = shard()
  accept(1)
  accept(2)
  const first = state.nextFor('phone')!
  expect(first.notification.notificationSeq).toBe(1)
  state.apply({ t: 'retry', id: first.id, dueAt: first.dueAt + 1000, attempts: 1 })
  expect(state.nextFor('phone')?.notification.notificationSeq).toBe(2)
})

it("counts an alert late when the shard kept it waiting, not its phone's earlier alerts", async () => {
  const { state, clock, accept, queued } = shard()
  const counts: Record<string, number> = {}
  const run = async () => {
    const held: Promise<void>[] = []
    const lanes = new PhoneLanes({
      state,
      record: (change) => state.apply(change),
      saved: async () => {},
      send: async () => {
        clock.now += 4000
        return { status: 'sent' }
      },
      hold: (work) => held.push(work),
      count: (name) => (counts[name] = (counts[name] ?? 0) + 1),
      now: () => clock.now
    })
    lanes.startAll()
    await Promise.all(held)
    expect(queued()).toEqual([])
  }
  for (let seq = 1; seq <= 5; seq++) {
    accept(seq)
  }
  await run()
  expect(counts).toEqual({ sent: 5 })
  accept(6)
  clock.now += 11_000
  await run()
  expect(counts).toEqual({ sent: 6, late: 1 })
})

it('rebuilds the same queue from a snapshot', () => {
  const { accept, state, queued, clock } = shard()
  accept(1, { notificationId: 'x' })
  accept(2)
  accept(3, { notificationId: 'x', kind: 'dismiss' })
  const parts = [...state.snapshot(300)]
  expect(parts.length).toBeGreaterThan(3)
  const copy = new ShardState()
  for (const part of parts) {
    copy.restore(decodeSnapshot(encodeSnapshot(part, IDS), IDS))
  }
  expect(copy.weight).toBeGreaterThan(0)
  expect(queued(copy)).toEqual(queued())
  // Not saved as dismissed, so only the hash of its ID can say so.
  const late = { notification: notification(1), dismissal: IDS.hash([HOST, 'epoch', 'x']) }
  expect(copy.isDismissed(late)).toBe(true)
  expect(copy.recentEvents(HOST, 'alert', clock.now)).toBe(2)
})

it('keeps a host to the phones it was last offered with', () => {
  const clock = { now: 1_800_000_000_000 }
  const saved: DeviceChange[] = []
  const devices = new ShardDevices(
    { devices: [], hosts: [] },
    (change) => saved.push(change),
    () => clock.now
  )
  const phone = (registrationId: string, version: number) =>
    ({ registrationId, platform: 'android', token: registrationId, dead: false, version }) as const
  const offer = (...phones: ReturnType<typeof phone>[]) =>
    devices.adopt({ hostFingerprint: HOST, devices: phones, readAt: clock.now })
  devices.put(HOST, phone('early', 1))
  expect(devices.knows(HOST)).toBe(false)
  expect(devices.size).toBe(0)

  offer(phone('a', 1), phone('b', 1))
  // Registered while the next offer was on its way.
  devices.put(HOST, phone('c', clock.now))
  offer(phone('a', 1))
  expect(['a', 'b', 'c'].map((id) => devices.owned(HOST, id) !== undefined)).toEqual([
    true,
    false,
    true
  ])
  devices.remove(HOST, 'a')
  offer(phone('a', 1))
  expect(devices.owned(HOST, 'a')).toBeUndefined()

  const before = saved.length
  clock.now += 4 * 24 * 3_600_000
  devices.forgetOld()
  expect(devices.knows(HOST)).toBe(false)
  expect(saved.slice(before)).toEqual([{ remove: 'c' }, { forget: HOST }])
})

it('weighs what it holds at least as much as a snapshot of it, and nothing once it is gone', () => {
  const { accept, clock, state, replayed } = shard()
  for (let seq = 1; seq <= 200; seq++) {
    accept(seq, {}, { hint: 'request', phone: `phone-${seq % 7}` })
    accept(seq, { kind: 'dismiss', notificationId: `other-${seq}` })
  }
  for (const [index, { id }] of [...state.queue.values()].entries()) {
    const receipt = {
      id,
      registrationId: 'phone-1',
      recipient: 'a'.repeat(64),
      silent: false,
      expiresAt: clock.now + 300_000
    }
    if (index % 2) {
      state.apply({ t: 'done', id, receipt })
    }
  }
  const [snapshot] = state.snapshot()
  const stored = encodeSnapshot(snapshot!, IDS).length
  expect(state.weight).toBeGreaterThan(stored)
  expect(state.weight).toBeLessThan(stored * 2)
  expect(replayed().weight).toBeGreaterThan(0)
  for (const { id } of state.queue.values()) {
    state.apply({ t: 'done', id })
  }
  state.forgetOld(clock.now + PUSH_LIMITS.eventQuotaWindowMs)
  expect(state.weight).toBe(0)
})

it('lets one host queue only so much, and others as before', () => {
  const { accept, state } = shard()
  for (let index = 0; index < MAX_QUEUED_PER_HOST; index++) {
    accept(1 + (index % 50), {}, { phone: `phone-${index}` })
  }
  expect(accept(51).status).toBe('rate_limited')
  expect(accept(1, {}, { phone: 'phone-0' }).status).toBe('queued')
  expect(accept(1, {}, { host: 'Zb3_-xYz01234567' }).status).toBe('queued')
  const [first] = state.queue.keys()
  state.apply({ t: 'done', id: first! })
  expect(accept(51).status).toBe('queued')
})

it('asks a shard again through a restart, and gives up on one that is down, hung or overloaded', async () => {
  const patience = { totalMs: 200, attemptMs: 50, pauseMs: 10 }
  let calls = 0
  const ask = async (call: () => Promise<{ ok: true }>) => {
    calls = 0
    return await askShard(
      () => {
        calls++
        return call()
      },
      () => {},
      patience
    )
  }
  const down = () => Promise.reject(new Error('down'))
  expect(await ask(() => (calls < 3 ? down() : Promise.resolve({ ok: true })))).toEqual({
    ok: true
  })
  expect(await ask(down)).toBeNull()
  expect(calls).toBeGreaterThan(5)
  expect(await ask(() => new Promise(() => {}))).toBeNull()
  expect(calls).toBeGreaterThan(1)
  expect(
    await ask(() => Promise.reject(Object.assign(new Error('overloaded'), { overloaded: true })))
  ).toBeNull()
  expect(calls).toBe(1)
})
