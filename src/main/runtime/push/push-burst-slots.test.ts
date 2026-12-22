import { describe, expect, it } from 'vitest'
import { agentTurnNotificationFields } from '../../../shared/notifications/agent-turn-notification-fields'
import { PushBurstSlots, pushAlertId, pushBurstHolder } from './push-burst-slots'

describe('PushBurstSlots', () => {
  it('covers the delivered turn but not a new one in the same workspace after the burst', async () => {
    const slots = new PushBurstSlots()
    const devices = [{ pushRegistration: { tokenDigest: 'phone' } }]
    const slot = slots.reserve(pushBurstHolder('device', 'phone'), 'workspace', 1_000)
    if (!slot) {
      throw new Error('the first push must hold its slot')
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
      Promise.resolve({ digest: 'phone', expiresAt: 61_001 }),
      alertId(1_000)
    )

    const request = { subject: 'workspace', tokenDigests: ['phone'] }
    const covered = (turnEndedAt: number, now = 61_000) =>
      slots.coveredDigests(devices, { ...request, alertId: alertId(turnEndedAt) }, now)
    expect(await covered(1_000)).toEqual(['phone'])
    expect(await covered(9_000)).toEqual([])
    expect(await covered(1_000, 61_001)).toEqual([])
  })

  it('releases stale coverage and admits a new push after the clock moves backwards', async () => {
    const slots = new PushBurstSlots()
    const holder = pushBurstHolder('phone', 'digest')
    const slot = slots.reserve(holder, 'subject', 60_000)
    if (!slot) {
      throw new Error('the first push must hold its slot')
    }
    slots.recordDelivery(slot, Promise.resolve({ digest: 'digest', expiresAt: 0 }))
    const devices = [{ deviceId: 'phone', pushRegistration: { tokenDigest: 'digest' } }]
    const request = { subject: 'subject', tokenDigests: ['digest'] }
    expect(await slots.coveredDigests(devices, request, 61_000)).toEqual(['digest'])
    expect(await slots.coveredDigests(devices, request, 1_000)).toEqual([])
    expect(slots.reserve(holder, 'subject', 1_000)).not.toBeNull()
    expect(slots.reserve(holder, 'subject', 1_001)).toBeNull()
    expect(slots.reserve(holder, 'subject', 6_000)).not.toBeNull()
  })
})
