import { describe, expect, it } from 'vitest'
import { NOTIFICATION_COOLDOWN_MS } from '../../../shared/notifications/notification-burst-cooldown'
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

  it('elects one concurrent mirroring caller when host delivery fails and resets after cooldown', async () => {
    const slots = new PushBurstSlots()
    const holder = pushBurstHolder('phone', 'digest')
    const slot = slots.reserve(holder, 'subject', 10_000)
    if (!slot) {
      throw new Error('the host push must hold its slot')
    }
    let finishDelivery: ((digest: string | undefined) => void) | undefined
    slots.recordDelivery(
      slot,
      new Promise<string | undefined>((resolve) => {
        finishDelivery = resolve
      })
    )
    const devices = [{ deviceId: 'phone', pushRegistration: { tokenDigest: 'digest' } }]
    const request = { subject: 'subject', tokenDigests: ['digest'] }

    const first = slots.coveredDigests(devices, request, 10_100)
    const second = slots.coveredDigests(devices, request, 10_200)
    finishDelivery?.(undefined)

    const [firstResult, secondResult] = await Promise.all([first, second])
    expect([firstResult, secondResult].sort((a, b) => a.length - b.length)).toEqual([
      [],
      ['digest']
    ])

    // A new turn past the burst cooldown can claim forwarding again.
    expect(await slots.coveredDigests(devices, request, 10_000 + NOTIFICATION_COOLDOWN_MS)).toEqual(
      []
    )
  })

  it('marks both concurrent callers covered when host delivery succeeds without consuming a forwarding claim', async () => {
    const slots = new PushBurstSlots()
    const holder = pushBurstHolder('phone', 'digest')
    const slot = slots.reserve(holder, 'subject', 10_000)
    if (!slot) {
      throw new Error('the host push must hold its slot')
    }
    let finishDelivery: ((digest: string | undefined) => void) | undefined
    slots.recordDelivery(
      slot,
      new Promise<string | undefined>((resolve) => {
        finishDelivery = resolve
      })
    )
    const devices = [{ deviceId: 'phone', pushRegistration: { tokenDigest: 'digest' } }]
    const request = { subject: 'subject', tokenDigests: ['digest'] }

    const first = slots.coveredDigests(devices, request, 10_100)
    const second = slots.coveredDigests(devices, request, 10_200)
    finishDelivery?.('digest')

    expect(await Promise.all([first, second])).toEqual([['digest'], ['digest']])
    // Forwarding claim remains unconsumed because host delivery succeeded.
    expect(await slots.coveredDigests([], request, 10_300)).toEqual([])
  })

  it('elects one mirroring caller when the phone is not registered on the execution host', async () => {
    const slots = new PushBurstSlots()
    const request = { subject: 'subject', tokenDigests: ['digest'] }

    expect(await slots.coveredDigests([], request, 10_000)).toEqual([])
    expect(await slots.coveredDigests([], request, 10_100)).toEqual(['digest'])
    expect(await slots.coveredDigests([], request, 10_000 + NOTIFICATION_COOLDOWN_MS)).toEqual([])
  })
})
