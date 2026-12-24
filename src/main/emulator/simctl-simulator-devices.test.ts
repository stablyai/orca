import { describe, expect, it } from 'vitest'
import { selectSimulatorDevice, type SimulatorDevice } from './simctl-simulator-devices'

describe('selectSimulatorDevice', () => {
  it('prefers an available booted simulator over earlier same-named stale copies', () => {
    const devices: SimulatorDevice[] = [
      {
        udid: '11111111-1111-1111-1111-111111111111',
        name: 'iPhone 16',
        state: 'Shutdown',
        runtime: 'com.apple.CoreSimulator.SimRuntime.iOS-17-5',
        isAvailable: false
      },
      {
        udid: '22222222-2222-2222-2222-222222222222',
        name: 'iPhone 16',
        state: 'Shutdown',
        runtime: 'com.apple.CoreSimulator.SimRuntime.iOS-18-0',
        isAvailable: true
      },
      {
        udid: '33333333-3333-3333-3333-333333333333',
        name: 'iPhone 16',
        state: 'Booted',
        runtime: 'com.apple.CoreSimulator.SimRuntime.iOS-18-2',
        isAvailable: true
      }
    ]

    expect(selectSimulatorDevice(devices, 'iPhone 16')?.udid).toBe(
      '33333333-3333-3333-3333-333333333333'
    )
  })
})
