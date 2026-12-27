import { expect, it } from 'vitest'
import { PUSH_LIMITS } from '@orca-cloud/push-contract/push-limits'
import type { PushNotification } from '@orca-cloud/push-contract/send-messages'
import { acceptAlert } from '../src/accept-alert'
import { ShardState, type ShardChange } from '../src/shard-state'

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

it('queues an alert once per phone, and refuses changed content under the same number', () => {
  const { accept, queued, replayed } = shard()
  for (const phone of ['a', 'b', 'a', 'b']) {
    expect(accept(1, {}, { phone })).toEqual({ registrationId: phone, status: 'queued' })
  }
  expect(accept(1, { title: 'Changed' }, { phone: 'c' }).status).toBe('error')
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

it('never queues an old event again, for a day', () => {
  const { accept, clock, state } = shard()
  accept(1)
  clock.now += PUSH_LIMITS.eventQuotaWindowMs
  state.forgetOld(clock.now)
  expect(state.events.size).toBe(0)
  expect(accept(1).status).toBe('error')
  const [row] = state.seen.takeChanged()
  const restarted = shard()
  restarted.clock.now = clock.now
  restarted.state.seen.load(row!.hour, row!.body)
  expect(restarted.accept(1).status).toBe('error')
  expect(restarted.accept(2).status).toBe('queued')
  state.seen.forgetBefore(clock.now + 25 * 3_600_000)
  expect(accept(1).status).toBe('queued')
})

it('remembers every one of many old events', () => {
  const { state } = shard()
  const key = (index: number) =>
    ((BigInt(index) * 0x9e3779b97f4a7c15n) % 2n ** 64n)
      .toString(16)
      .padStart(16, '0')
      .padEnd(32, '0')
  for (let index = 0; index < 50_000; index++) {
    state.seen.add(key(index), 0)
  }
  expect(
    Array.from({ length: 50_000 }, (_, index) => state.seen.has(key(index))).every(Boolean)
  ).toBe(true)
  expect(
    Array.from({ length: 1000 }, (_, index) => state.seen.has(key(index + 50_000))).some(Boolean)
  ).toBe(false)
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

it('rebuilds the same queue from a snapshot', () => {
  const { accept, state, queued, clock } = shard()
  accept(1, { notificationId: 'x' })
  accept(2)
  accept(3, { notificationId: 'x', kind: 'dismiss' })
  const copy = new ShardState()
  copy.restore(JSON.parse(JSON.stringify(state.snapshot())))
  expect(queued(copy)).toEqual(queued())
  expect(copy.isDismissed(HOST, notification(1, { notificationId: 'x' }))).toBe(true)
  expect(copy.recentEvents(HOST, 'alert', clock.now)).toBe(2)
})
