import { describe, expect, it } from 'vitest'
import { PushBurstSlots, pushBurstHolder } from './push-burst-slots'

describe('PushBurstSlots', () => {
  it('releases stale coverage and admits a new push after the clock moves backwards', async () => {
    const slots = new PushBurstSlots()
    const holder = pushBurstHolder('phone', 'digest')
    const slot = slots.reserve(holder, 'subject', 60_000)
    if (!slot) {
      throw new Error('the first push must hold its slot')
    }
    slots.recordDelivery(slot, Promise.resolve('digest'), 'alert-1')
    await Promise.resolve()
    const devices = [{ deviceId: 'phone', pushRegistration: { tokenDigest: 'digest' } }]
    const request = { subject: 'subject', tokenDigests: ['digest'] }
    expect(await slots.coveredDigests(devices, request, 61_000)).toEqual(['digest'])
    expect(await slots.coveredDigests(devices, request, 1_000)).toEqual([])
    expect(slots.reserve(holder, 'subject', 1_000)).not.toBeNull()
    expect(slots.reserve(holder, 'subject', 1_001)).toBeNull()
    expect(slots.reserve(holder, 'subject', 6_000)).not.toBeNull()
  })

  it('reports coverage after the cooldown expires when the host delivered the push', async () => {
    const slots = new PushBurstSlots()
    const holder = pushBurstHolder('phone', 'digest')
    const slot = slots.reserve(holder, 'subject', 60_000)
    if (!slot) {
      throw new Error('the first push must hold its slot')
    }
    slots.recordDelivery(slot, Promise.resolve('digest'), 'alert-1')
    await Promise.resolve()
    const devices = [{ deviceId: 'phone', pushRegistration: { tokenDigest: 'digest' } }]
    const request = { subject: 'subject', tokenDigests: ['digest'], alertKey: 'alert-1' }
    expect(await slots.coveredDigests(devices, request, 121_000)).toEqual(['digest'])
  })

  it('stops reporting coverage once a newer push reserves the slot again', async () => {
    const slots = new PushBurstSlots()
    const holder = pushBurstHolder('phone', 'digest')
    const slot = slots.reserve(holder, 'subject', 60_000)
    if (!slot) {
      throw new Error('the first push must hold its slot')
    }
    slots.recordDelivery(slot, Promise.resolve('digest'), 'alert-1')
    await Promise.resolve()
    const devices = [{ deviceId: 'phone', pushRegistration: { tokenDigest: 'digest' } }]
    const request = { subject: 'subject', tokenDigests: ['digest'], alertKey: 'alert-1' }
    expect(await slots.coveredDigests(devices, request, 61_000)).toEqual(['digest'])
    expect(await slots.coveredDigests(devices, request, 121_000)).toEqual(['digest'])
    expect(slots.reserve(holder, 'subject', 65_000)).not.toBeNull()
    expect(await slots.coveredDigests(devices, request, 121_000)).toEqual([])
  })

  it('a failed gateway delivery never counts as coverage', async () => {
    const slots = new PushBurstSlots()
    const holder = pushBurstHolder('phone', 'digest')
    const slot = slots.reserve(holder, 'subject', 60_000)
    if (!slot) {
      throw new Error('the first push must hold its slot')
    }
    slots.recordDelivery(slot, Promise.resolve(undefined), 'alert-1')
    await Promise.resolve()
    const devices = [{ deviceId: 'phone', pushRegistration: { tokenDigest: 'digest' } }]
    const request = { subject: 'subject', tokenDigests: ['digest'], alertKey: 'alert-1' }
    expect(await slots.coveredDigests(devices, request, 61_000)).toEqual([])
    expect(await slots.coveredDigests(devices, request, 121_000)).toEqual([])
    expect(slots.reserve(holder, 'subject', 65_000)).not.toBeNull()
    expect(await slots.coveredDigests(devices, request, 121_000)).toEqual([])
  })

  it('a superseded push that resolves after a newer failed one never restores coverage', async () => {
    const slots = new PushBurstSlots()
    const holder = pushBurstHolder('phone', 'digest')
    const devices = [{ deviceId: 'phone', pushRegistration: { tokenDigest: 'digest' } }]
    const request = { subject: 'subject', tokenDigests: ['digest'], alertKey: 'alert-1' }
    const first = slots.reserve(holder, 'subject', 60_000)
    if (!first) {
      throw new Error('the first push must hold its slot')
    }
    let resolveFirst: (digest: string | undefined) => void = () => {}
    const firstDelivery = new Promise<string | undefined>((resolve) => {
      resolveFirst = resolve
    })
    slots.recordDelivery(first, firstDelivery, 'alert-1')
    // The first push is still pending past its cooldown: a newer push takes the slot.
    expect(slots.reserve(holder, 'subject', 70_000)).not.toBeNull()
    // The newer push fails its gateway delivery.
    slots.recordDelivery(first, Promise.resolve(undefined), 'alert-1')
    await Promise.resolve()
    // The superseded first push then succeeds: it must not write the retained record.
    resolveFirst('digest')
    await Promise.resolve()
    expect(await slots.coveredDigests(devices, request, 71_000)).toEqual([])
  })

  it('a later alert of the same subject is not covered by the earlier push past the cooldown', async () => {
    const slots = new PushBurstSlots()
    const holder = pushBurstHolder('phone', 'digest')
    const devices = [{ deviceId: 'phone', pushRegistration: { tokenDigest: 'digest' } }]
    const first = slots.reserve(holder, 'subject', 60_000)
    if (!first) {
      throw new Error('the first push must hold its slot')
    }
    slots.recordDelivery(first, Promise.resolve('digest'), 'alert-1')
    await Promise.resolve()
    const laterAlert = { subject: 'subject', tokenDigests: ['digest'], alertKey: 'alert-2' }
    expect(await slots.coveredDigests(devices, laterAlert, 70_000)).toEqual([])
    // The delivered alert itself stays covered for its late copies.
    const sameAlert = { subject: 'subject', tokenDigests: ['digest'], alertKey: 'alert-1' }
    expect(await slots.coveredDigests(devices, sameAlert, 70_000)).toEqual(['digest'])
  })

  it('retained coverage survives the eviction of its long-expired reservation', async () => {
    const slots = new PushBurstSlots()
    const holder = pushBurstHolder('phone', 'digest')
    const slot = slots.reserve(holder, 'subject', 60_000)
    if (!slot) {
      throw new Error('the first push must hold its slot')
    }
    slots.recordDelivery(slot, Promise.resolve('digest'), 'alert-1')
    await Promise.resolve()
    // Fifty other subjects evict the reservation; the delivered record keeps its stamp.
    for (let i = 0; i < 50; i++) {
      expect(slots.reserve(`digest:other${i}`, `subject-${i}`, 60_001)).not.toBeNull()
    }
    const devices = [{ deviceId: 'phone', pushRegistration: { tokenDigest: 'digest' } }]
    const request = { subject: 'subject', tokenDigests: ['digest'], alertKey: 'alert-1' }
    expect(await slots.coveredDigests(devices, request, 60_500)).toEqual(['digest'])
    expect(await slots.coveredDigests(devices, request, 121_000)).toEqual(['digest'])
    // The retained stamp still releases the record when the clock steps backwards.
    expect(await slots.coveredDigests(devices, request, 1_000)).toEqual([])
  })

  it('an alert without an identity keeps coverage only inside the cooldown', async () => {
    const slots = new PushBurstSlots()
    const holder = pushBurstHolder('phone', 'digest')
    const slot = slots.reserve(holder, 'subject', 60_000)
    if (!slot) {
      throw new Error('the first push must hold its slot')
    }
    slots.recordDelivery(slot, Promise.resolve('digest'))
    await Promise.resolve()
    const devices = [{ deviceId: 'phone', pushRegistration: { tokenDigest: 'digest' } }]
    const request = { subject: 'subject', tokenDigests: ['digest'] }
    expect(await slots.coveredDigests(devices, request, 61_000)).toEqual(['digest'])
    expect(await slots.coveredDigests(devices, request, 70_000)).toEqual([])
  })
})
