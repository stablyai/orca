import { describe, expect, it } from 'vitest'
import { PUSH_COVERAGE_WINDOW_MS, PushBurstSlots, pushBurstHolder } from './push-burst-slots'

describe('PushBurstSlots', () => {
  it('releases stale coverage and admits a new push after the clock moves backwards', async () => {
    const slots = new PushBurstSlots()
    const holder = pushBurstHolder('phone', 'digest')
    const slot = slots.reserve(holder, 'subject', 60_000)
    if (!slot) {
      throw new Error('the first push must hold its slot')
    }
    slots.recordDelivery(slot, Promise.resolve('digest'))
    const devices = [{ deviceId: 'phone', pushRegistration: { tokenDigest: 'digest' } }]
    const request = { subject: 'subject', tokenDigests: ['digest'] }
    expect(await slots.coveredDigests(devices, request, 61_000)).toEqual(['digest'])
    expect(await slots.coveredDigests(devices, request, 1_000)).toEqual([])
    expect(slots.reserve(holder, 'subject', 1_000)).not.toBeNull()
    expect(slots.reserve(holder, 'subject', 1_001)).toBeNull()
    expect(slots.reserve(holder, 'subject', 6_000)).not.toBeNull()
  })

  it('covers a mirror that asks after the burst cooldown, until the coverage window ends', async () => {
    const slots = new PushBurstSlots()
    const holder = pushBurstHolder('phone', 'digest')
    const slot = slots.reserve(holder, 'subject', 0)
    if (!slot) {
      throw new Error('the first push must hold its slot')
    }
    slots.recordDelivery(slot, Promise.resolve('digest'))
    const devices = [{ deviceId: 'phone', pushRegistration: { tokenDigest: 'digest' } }]
    const request = { subject: 'subject', tokenDigests: ['digest'] }
    // A parked mirror's late ask, past the 5 s burst cooldown.
    expect(await slots.coveredDigests(devices, request, 8_000)).toEqual(['digest'])
    expect(await slots.coveredDigests(devices, { ...request, subject: 'other' }, 8_000)).toEqual([])
    expect(await slots.coveredDigests(devices, request, PUSH_COVERAGE_WINDOW_MS)).toEqual([])
    expect(slots.reserve(holder, 'subject', 4_999)).toBeNull()
    // A later alert on the subject reserves anew; its failed push is not covered by the earlier one.
    const next = slots.reserve(holder, 'subject', 5_000)
    if (!next) {
      throw new Error('the burst cooldown must release at 5 s')
    }
    slots.recordDelivery(next, Promise.resolve(undefined))
    expect(await slots.coveredDigests(devices, request, 8_000)).toEqual([])
  })
})
