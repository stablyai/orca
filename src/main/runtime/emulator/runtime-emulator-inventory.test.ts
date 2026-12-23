import { describe, expect, it } from 'vitest'
import type { EmulatorBridge } from '../../emulator/emulator-bridge'
import {
  inspectHostEmulatorAvailability,
  listHostEmulatorDevices,
  listHostSimulators
} from './runtime-emulator-inventory'

// Every inventory probe goes through the bridge, which runs adb (starting its server) and simctl.
const bridgeThatMustNotProbe = (): EmulatorBridge => {
  throw new Error('probed adb/simctl while the emulator is disabled')
}

describe('emulator inventory while the Mobile Emulator is disabled', () => {
  const host = { getSettings: () => ({ mobileEmulatorEnabled: false }) }

  it('answers without touching adb or simctl', async () => {
    await expect(
      inspectHostEmulatorAvailability(host, bridgeThatMustNotProbe)
    ).resolves.toMatchObject({ available: false, devices: [], messageCode: 'disabled' })
    await expect(listHostEmulatorDevices(host, bridgeThatMustNotProbe)).rejects.toMatchObject({
      code: 'emulator_disabled'
    })
    await expect(listHostSimulators(host, bridgeThatMustNotProbe)).rejects.toMatchObject({
      code: 'emulator_disabled'
    })
  })

  it('still probes when the setting was never written', async () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a fake of only the bridge call listSimulators makes.
    const bridge = { listSimulators: async () => [] } as unknown as EmulatorBridge
    await expect(listHostSimulators({ getSettings: () => ({}) }, () => bridge)).resolves.toEqual([])
  })
})
