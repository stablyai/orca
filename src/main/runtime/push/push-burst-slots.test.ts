import { setImmediate } from 'node:timers/promises'
import { describe, expect, it } from 'vitest'
import { agentTurnNotificationFields } from '../../../shared/notifications/agent-turn-notification-fields'
import { PushBurstSlots, pushAlertId, pushBurstHolder } from './push-burst-slots'

function device(tokenDigest: string, registrationId = `reg-${tokenDigest}`) {
  return {
    deviceId: registrationId,
    pushRegistration: { tokenDigest, registrationId, expiresAt: 90_000, filter: {} }
  }
}

describe('PushBurstSlots', () => {
  const none = { coveredTokenDigests: [], silentTokenDigests: [] }

  it('covers the delivered turn but not a new one in the same workspace after the burst', async () => {
    let now = 1_000
    const slots = new PushBurstSlots(() => now)
    const devices = [device('phone'), device('other')]
    const slot = slots.reserve(pushBurstHolder('device', 'phone'), 'workspace', 1_000)
    const other = slots.reserve(pushBurstHolder('other', 'other'), 'workspace', 56_001)
    if (!slot || !other) {
      throw new Error('each phone must hold its own slot')
    }
    const alertId = (turnEndedAt: number) =>
      pushAlertId({
        paneKey: 'tab:leaf',
        ...agentTurnNotificationFields(
          { state: 'done', stateStartedAt: 1_000, turnEndedAt },
          'done',
          null
        )
      })
    slots.recordDelivery(
      slot,
      Promise.resolve({
        digest: 'phone',
        registrationId: 'reg-phone',
        expiresAt: 65_501,
        silent: true
      }),
      alertId(1_000)
    )

    const request = { subject: 'workspace', tokenDigests: ['phone', 'other'] }
    const covered = (turnEndedAt: number, live = devices) =>
      slots.coveredDigests(
        { listDevices: () => live },
        { ...request, alertId: alertId(turnEndedAt) }
      )
    expect(await covered(1_000)).toEqual({ coveredTokenDigests: ['phone'], silentTokenDigests: [] })
    now = 61_000
    expect(await covered(1_000)).toEqual({
      coveredTokenDigests: [],
      silentTokenDigests: ['phone']
    })
    expect(await covered(9_000)).toEqual(none)
    expect(await covered(1_000, [device('phone', 'other-pairing')])).toEqual(none)

    const retry = Promise.withResolvers<{
      digest: string
      registrationId: string
      expiresAt: number
    }>()
    slots.recordDelivery(other, retry.promise)
    const pending = covered(1_000)
    await setImmediate()
    now = 61_001
    retry.resolve({ digest: 'other', registrationId: 'reg-other', expiresAt: 0 })
    expect(await pending).toEqual(none)
  })

  it('keeps a fallback when a timed-out registration could still replace the recipient', async () => {
    const slots = new PushBurstSlots(() => 1_000)
    const phone = device('phone')
    const registry = { listDevices: () => [phone] }
    const request = { subject: 'subject', tokenDigests: ['phone'] }
    const key = slots.reserve(pushBurstHolder(phone.deviceId, 'phone'), request.subject, 1_000)
    if (!key) {
      throw new Error('the first push must hold its slot')
    }
    slots.recordDelivery(
      key,
      Promise.resolve({ digest: 'phone', registrationId: 'reg-phone', expiresAt: 0 })
    )
    const renewal = slots.beginRegistration(registry, phone.deviceId, 'phone')
    expect(await slots.coveredDigests(registry, request)).toEqual({
      coveredTokenDigests: ['phone'],
      silentTokenDigests: []
    })
    renewal()
    slots.beginRegistration(registry, phone.deviceId, 'other')
    const retry = slots.beginRegistration(registry, phone.deviceId, 'phone')
    retry()
    expect(await slots.coveredDigests(registry, request)).toEqual(none)
  })

  it('releases stale coverage and admits a new push after the clock moves backwards', async () => {
    let now = 61_000
    const slots = new PushBurstSlots(() => now)
    const holder = pushBurstHolder('phone', 'digest')
    const slot = slots.reserve(holder, 'subject', 60_000)
    if (!slot) {
      throw new Error('the first push must hold its slot')
    }
    slots.recordDelivery(
      slot,
      Promise.resolve({ digest: 'digest', registrationId: 'reg-digest', expiresAt: 0 })
    )
    const devices = { listDevices: () => [device('digest')] }
    const request = { subject: 'subject', tokenDigests: ['digest'] }
    expect(await slots.coveredDigests(devices, request)).toEqual({
      coveredTokenDigests: ['digest'],
      silentTokenDigests: []
    })
    expect(
      await slots.coveredDigests({ listDevices: () => [device('digest', 'new-pairing')] }, request)
    ).toEqual(none)
    now = 1_000
    expect(await slots.coveredDigests(devices, request)).toEqual(none)
    expect(slots.reserve(holder, 'subject', 1_000)).not.toBeNull()
    expect(slots.reserve(holder, 'subject', 1_001)).toBeNull()
    expect(slots.reserve(holder, 'subject', 6_000)).not.toBeNull()
  })
})
