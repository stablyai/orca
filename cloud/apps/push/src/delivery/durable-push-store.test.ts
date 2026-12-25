import { afterEach, describe, expect, it } from 'vitest'
import { PushDeviceRegistryStore } from '../devices/device-registry-store.js'
import { DurablePushStore, DELIVERY_LEASE_MS } from './durable-push-store.js'
import {
  cleanupDurablePushFixtures,
  fixture,
  notification
} from './durable-push-store.test-fixture.js'

afterEach(cleanupDurablePushFixtures)

describe('durable push acceptance', () => {
  it('queues one delivery per event and recovers work across service instances', async () => {
    const { db, store, clock, advance } = await fixture()
    await store.accept('host', 'phone', notification(1))
    const restarted = new DurablePushStore(db, clock)
    await restarted.accept('host', 'phone', notification(1))
    advance(1)
    await restarted.accept('host', 'phone', notification(2))
    const delivery = await restarted.claim()
    expect(delivery?.notification.notificationSeq).toBe(1)
    expect(await store.claim()).toBeNull()
    advance(DELIVERY_LEASE_MS)
    const reclaimed = await store.claim()
    expect(reclaimed?.id).toBe(delivery?.id)
    expect(reclaimed?.lease).not.toBe(delivery?.lease)
    await restarted.finish(delivery!)
    expect(await store.claim()).toBeNull()
    await store.finish(reclaimed!)
    const second = await restarted.claim()
    expect(second?.notification.notificationSeq).toBe(2)
    await restarted.finish(second!)
    expect(await restarted.claim()).toBeNull()
  })

  it.each(['expiry', 'unpair'])(
    'covers the accepted destination and sound only until %s',
    async (end) => {
      const { store, db, clock, advance } = await fixture()
      const devices = new PushDeviceRegistryStore(db, clock)
      const phone = await devices.upsert({
        hostFingerprint: 'host',
        deviceId: 'phone',
        platform: 'android',
        token: 'token'
      })
      if (!phone.ok) {
        throw new Error('Device registration failed')
      }
      const alert = { ...notification(1), sound: false }
      const { receiptId } = await store.accept('host', phone.registrationId, alert, 'request')
      const pending = (await store.claim())!
      expect(receiptId).toBe(pending.id)
      expect(await store.covers(pending.id, 'phone-a', false)).toBe(false)
      await store.finish(pending, undefined, 'phone-a')
      const replay = await store.accept('host', phone.registrationId, alert, 'request')
      expect(replay.receiptId).toBe(pending.id)
      expect(await store.covers(pending.id, 'phone-b', false)).toBe(false)
      expect(await store.covers(pending.id, 'phone-a', true)).toBe(false)
      expect(await store.covers(pending.id, 'phone-a', false)).toBe(true)
      if (end === 'expiry') {
        advance(300_000)
      } else {
        await devices.deleteOwned('host', phone.registrationId)
      }
      expect(await store.covers(pending.id, 'phone-a', false)).toBe(false)
    }
  )

  it('never extends expiry and refuses conflicting duplicate content', async () => {
    const { store, advance } = await fixture()
    await store.accept('host', 'phone', notification(1))
    expect(
      (await store.accept('host', 'phone', { ...notification(1), body: 'changed' })).status
    ).toBe('error')
    const delivery = (await store.claim())!
    await store.finish(delivery, 10 * 60_000)
    advance(60_000)
    expect(await store.claim()).toBeNull()
    advance(5 * 60_000)
    expect((await store.accept('host', 'phone', notification(1))).status).toBe('error')
  })

  it('orders a due retry before a fresh first attempt without delaying the retry', async () => {
    const { store, advance } = await fixture()
    await store.accept('host', 'phone', notification(1))
    const first = (await store.claim())!
    await store.finish(first, 1000)
    expect(await store.claim()).toBeNull()

    advance(1000)
    await store.accept('host', 'phone', notification(2))
    const retry = (await store.claim())!
    expect(retry.notification.notificationSeq).toBe(1)
    await store.finish(retry)
    const fresh = (await store.claim())!
    expect(fresh?.notification.notificationSeq).toBe(2)
    await store.finish(fresh!)
  })

  it('rolls quota and payload back together if persistence fails', async () => {
    const { db, store } = await fixture()
    await db.query('ALTER TABLE push_delivery_batches RENAME TO push_delivery_batches_unavailable')
    try {
      await expect(store.accept('host', 'phone', notification(1))).rejects.toThrow(
        /push_delivery_batches/
      )
      expect(await db.query('SELECT * FROM push_events')).toEqual([])
      expect(await db.query('SELECT * FROM push_event_recipients')).toEqual([])
    } finally {
      await db.query(
        'ALTER TABLE push_delivery_batches_unavailable RENAME TO push_delivery_batches'
      )
    }
  })
})

it('serializes concurrent instances at the quota boundary', async () => {
  const { db, store, clock } = await fixture()
  for (let seq = 0; seq < 299; seq++) await store.accept('host', 'phone', notification(seq))
  const second = new DurablePushStore(db, clock)
  const results = await Promise.all(
    Array.from({ length: 6 }, (_, index) =>
      (index % 2 ? store : second).accept('host', 'phone', notification(400 + index))
    )
  )
  expect(results.filter((result) => result.status === 'queued')).toHaveLength(1)
  expect(results.filter((result) => result.status === 'rate_limited')).toHaveLength(5)
})

it('cancels unsent alerts and prevents an older replay after dismissal', async () => {
  const { store } = await fixture()
  const alert = notification(1)
  await store.accept('host', 'phone', alert)
  await store.accept('host', 'phone', {
    ...notification(2, 'dismiss'),
    notificationId: alert.notificationId
  })
  const delivery = (await store.claim())!
  expect(delivery.notification.kind).toBe('dismiss')
  await store.finish(delivery)
  expect(await store.claim()).toBeNull()
  await store.accept('host', 'another-phone', alert)
  expect(await store.claim()).toBeNull()
})

it('does not resurrect an in-flight alert after a dismissal and transient provider failure', async () => {
  const { store, advance } = await fixture()
  await store.accept('host', 'phone', notification(1))
  const inFlight = (await store.claim())!
  await store.accept('host', 'phone', {
    ...notification(2, 'dismiss'),
    notificationId: notification(1).notificationId
  })
  await store.finish(inFlight, 1000)
  const dismissal = (await store.claim())!
  expect(dismissal.notification.kind).toBe('dismiss')
  await store.finish(dismissal)
  advance(1000)
  expect(await store.claim()).toBeNull()
  expect(await store.pendingCount('phone')).toBe(0)
})
