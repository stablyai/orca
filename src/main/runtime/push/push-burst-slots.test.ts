import { describe, expect, it } from 'vitest'
import { agentTurnNotificationFields } from '../../../shared/notifications/agent-turn-notification-fields'
import { agentPushTurnId } from './mobile-push-delivery-policy'
import { PushBurstSlots, pushAlertId, pushBurstHolder } from './push-burst-slots'

function device(tokenDigest: string, registrationId = `reg-${tokenDigest}`) {
  return {
    deviceId: registrationId,
    pushRegistration: { tokenDigest, registrationId, expiresAt: 90_000, filter: {} }
  }
}

describe('PushBurstSlots', () => {
  const none = { coveredTokenDigests: [] }

  it('forwards a receipt only for the same turn after the burst without suppressing fallback', async () => {
    let now = 1_000
    const slots = new PushBurstSlots(() => now)
    const devices = [device('phone')]
    const slot = slots.reserve(pushBurstHolder('device', 'phone'), 'workspace', 1_000)
    if (!slot) {
      throw new Error('the first push must hold its slot')
    }
    const alertId = (turnEndedAt: number) =>
      pushAlertId({
        paneKey: 'tab:leaf',
        agentState: 'done',
        agentTurnId: agentPushTurnId({
          source: 'agent-task-complete',
          ...agentTurnNotificationFields(
            { state: 'done', stateStartedAt: 1_000, turnEndedAt },
            'done',
            null
          )
        })
      })
    slots.recordDelivery(
      slot,
      Promise.resolve({
        digest: 'phone',
        registrationId: 'reg-phone',
        receiptId: 'batch'
      }),
      alertId(1_000)
    )

    const request = { subject: 'workspace', tokenDigests: ['phone'] }
    const covered = (turnEndedAt: number, live = devices) =>
      slots.coveredDigests(
        { listDevices: () => live },
        { ...request, alertId: alertId(turnEndedAt) }
      )
    expect(await covered(1_000)).toEqual({ coveredTokenDigests: ['phone'] })
    now = 61_000
    expect(await covered(1_000)).toEqual({
      coveredTokenDigests: [],
      receipts: [{ tokenDigest: 'phone', receiptId: 'batch' }]
    })
    expect(await covered(9_000)).toEqual(none)
    expect(await covered(1_000, [device('phone', 'other-pairing')])).toEqual(none)
  })

  it('releases stale coverage and admits a new push after the clock moves backwards', async () => {
    let now = 61_000
    const slots = new PushBurstSlots(() => now)
    const holder = pushBurstHolder('phone', 'digest')
    const slot = slots.reserve(holder, 'subject', 60_000)
    if (!slot) {
      throw new Error('the first push must hold its slot')
    }
    slots.recordDelivery(slot, Promise.resolve({ digest: 'digest', registrationId: 'reg-digest' }))
    const devices = { listDevices: () => [device('digest')] }
    const request = { subject: 'subject', tokenDigests: ['digest'] }
    expect(await slots.coveredDigests(devices, request)).toEqual({
      coveredTokenDigests: ['digest']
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
