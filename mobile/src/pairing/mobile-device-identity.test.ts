import { describe, expect, it, vi } from 'vitest'

vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }))
vi.mock('expo-device', () => ({ modelName: 'iPad Pro' }))
vi.mock('expo-constants', () => ({
  default: {
    expoConfig: {
      name: 'Orca',
      ios: { bundleIdentifier: 'com.example.orca', buildNumber: '1019' }
    }
  }
}))

import { declareMobileDevice } from './mobile-device-identity'

describe('declareMobileDevice', () => {
  it('sends the model, app and build, and tolerates a host that refuses the method', async () => {
    const accepted = {
      sendRequest: vi.fn(async () => ({
        id: 'x',
        ok: true as const,
        result: {},
        _meta: { runtimeId: 'r' }
      }))
    }
    await expect(declareMobileDevice(accepted as never)).resolves.toBe(true)
    expect(accepted.sendRequest).toHaveBeenCalledWith(
      'pairing.declareMobileDevice',
      {
        modelName: 'iPad Pro',
        appId: 'com.example.orca',
        appName: 'Orca',
        buildNumber: '1019'
      },
      expect.anything()
    )
    const refused = {
      sendRequest: vi.fn(async () => {
        throw new Error('unknown_method')
      })
    }
    await expect(declareMobileDevice(refused as never)).resolves.toBe(false)
  })
})
