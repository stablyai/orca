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
    slots.recordDelivery(slot, Promise.resolve('digest'))
    const devices = [{ deviceId: 'phone', pushRegistration: { tokenDigest: 'digest' } }]
    const request = { subject: 'subject', tokenDigests: ['digest'] }
    expect(await slots.coveredDigests(devices, request, 61_000)).toEqual(['digest'])
    expect(await slots.coveredDigests(devices, request, 1_000)).toEqual([])
    expect(slots.reserve(holder, 'subject', 1_000)).not.toBeNull()
    expect(slots.reserve(holder, 'subject', 1_001)).toBeNull()
    expect(slots.reserve(holder, 'subject', 6_000)).not.toBeNull()
  })

  it('keeps an unsettled delivery queryable across 50-key LRU eviction, cleans up on settle, and isolates newer turns', async () => {
    const slots = new PushBurstSlots()
    const holder = pushBurstHolder('phone', 'digest')
    const devices = [{ deviceId: 'phone', pushRegistration: { tokenDigest: 'digest' } }]
    const request = { subject: 'subject', tokenDigests: ['digest'] }

    const first = slots.reserve(holder, 'subject', 10_000)
    if (!first) {
      throw new Error('the first reservation must succeed')
    }
    let resolveFirst!: (value: string | undefined) => void
    slots.recordDelivery(
      first,
      new Promise((resolve) => {
        resolveFirst = resolve
      })
    )

    // Evict `first` past the 50-key cooldown cap while its retry delivery is still unsettled.
    for (let i = 0; i < 60; i += 1) {
      slots.reserve(pushBurstHolder(`dev-${i}`, `d-${i}`), `subj-${i}`, 10_001 + i)
    }

    const pendingCoverage = slots.coveredDigests(devices, request, 10_200)
    resolveFirst('digest')
    expect(await pendingCoverage).toEqual(['digest'])

    // Once settled, the evicted in-flight entry is removed instead of retained indefinitely.
    expect(await slots.coveredDigests(devices, request, 10_300)).toEqual([])

    // A stale reservation cannot overwrite a newer cooldown window's slot state.
    const second = slots.reserve(holder, 'subject', 20_000)
    if (!second) {
      throw new Error('the second reservation must succeed')
    }
    slots.recordDelivery(second, Promise.resolve(undefined))
    slots.recordDelivery(first, Promise.resolve('digest'))
    expect(await slots.coveredDigests(devices, request, 20_100)).toEqual([])
  })
})
