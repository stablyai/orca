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

  it('explains a browser link withheld by HTTPS-only instead of silently omitting it', () => {
    const output = formatPairingOffer({
      available: true,
      scope: 'runtime',
      pairingUrl: 'orca://pair?code=test',
      endpoint: 'ws://192.168.1.20:6768',
      deviceId: 'device-1',
      webClientUrl: null,
      browserLinkUnavailableReason: 'https_only_required',
      connectionMode: null,
      qr: null
    })
    expect(output).toContain('Browser link withheld because HTTPS-only browser links are required')
    expect(output).toContain('The access link still works for Orca clients.')
    expect(output).not.toContain('Or open it in a browser:')
  })
})
