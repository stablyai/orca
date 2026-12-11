import { describe, expect, it } from 'vitest'
import { formatPairingOffer } from './pair'

describe('formatPairingOffer', () => {
  it('names the Relay failure code next to the unavailable reason', () => {
    expect(
      formatPairingOffer({
        available: false,
        reason: 'relay_mint_failed',
        guidance: 'Retry Relay.',
        relayFailure: {
          code: 'relay_control_closed_4409',
          stage: 'create_pairing_relay',
          message: 'Relay pairing invite request failed'
        }
      })
    ).toBe('Pairing is unavailable (relay_mint_failed: relay_control_closed_4409). Retry Relay.')
  })
})
