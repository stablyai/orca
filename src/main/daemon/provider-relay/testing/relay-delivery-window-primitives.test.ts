import { describe, expect, it } from 'vitest'
import {
  RELAY_FLOW_INITIAL_CREDIT_BYTES,
  RELAY_FLOW_MAX_IN_FLIGHT_BYTES
} from '../../protocol/daemon-provider-relay-protocol'
import { RelayDeliveryWindow, relayRecordCreditBytes } from '../relay-delivery-window'

describe('RelayDeliveryWindow', () => {
  it('bounds idempotent grants and admits one oversized record only while idle', () => {
    const window = new RelayDeliveryWindow('attachment')
    expect(window.availableBytes).toBe(RELAY_FLOW_INITIAL_CREDIT_BYTES)
    expect(window.grant(1, RELAY_FLOW_MAX_IN_FLIGHT_BYTES)).toEqual({
      applied: true,
      availableBytes: RELAY_FLOW_MAX_IN_FLIGHT_BYTES,
      lastGrantId: 1
    })
    expect(window.consume(RELAY_FLOW_MAX_IN_FLIGHT_BYTES)).toBe(true)
    expect(window.grant(1, 1)).toMatchObject({ applied: false, lastGrantId: 1 })
    expect(window.canAdmit(1)).toBe(false)

    const oversized = relayRecordCreditBytes('x'.repeat(RELAY_FLOW_MAX_IN_FLIGHT_BYTES))
    const idle = new RelayDeliveryWindow('oversized')
    expect(idle.canAdmit(oversized)).toBe(true)
    expect(idle.consume(oversized)).toBe(true)
    expect(idle.canAdmit(oversized)).toBe(false)
  })
})
