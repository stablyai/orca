import { describe, expect, it } from 'vitest'
import { WEB_RUNTIME_CLIENT_CAPABILITIES } from '../../../../shared/remote-runtime/protocol/web-runtime-client-capabilities'
import { needsLegacyBotCounts } from './bots-list-facts'

describe('needsLegacyBotCounts', () => {
  it('returns false for paired Orca Web clients and true for clients without persistent Needs you support', () => {
    expect(
      needsLegacyBotCounts({
        pairedDeviceId: 'web-device',
        clientCapabilities: [...WEB_RUNTIME_CLIENT_CAPABILITIES]
      })
    ).toBe(false)
    expect(
      needsLegacyBotCounts({
        pairedDeviceId: 'old-device',
        clientCapabilities: []
      })
    ).toBe(true)
  })
})
