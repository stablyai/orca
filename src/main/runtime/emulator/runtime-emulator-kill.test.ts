import { describe, expect, it } from 'vitest'
import { EmulatorBridge } from '../../emulator/emulator-bridge'
import { emulatorBindingKey } from '../../../shared/emulator/emulator-pane-binding'
import {
  RuntimeEmulatorCommands,
  type RuntimeEmulatorCommandHost
} from './runtime-emulator-commands'

describe('a pane-scoped emulator kill', () => {
  it("stops only that pane's helper, never the workspace's primary device", async () => {
    const bridge = new EmulatorBridge()
    const stopped: string[] = []
    for (const backend of bridge.listBackends()) {
      // Only the process boundary is faked; target resolution and the registry are real.
      backend.resolveDeviceId = async (device) => device
      backend.stopHelperForDevice = async (udid) => void stopped.push(udid)
    }
    const session = (deviceUdid: string) => ({ deviceUdid, streamUrl: 'http://s', wsUrl: '' })
    bridge.registerActiveEmulator('wt', session('IOS-1'), { backend: 'ios' })
    bridge.registerActiveEmulator(emulatorBindingKey('wt', 'tab-2'), session('emulator-5554'), {
      backend: 'android'
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a fake of only the host calls kill makes.
    const host = {
      getEmulatorBridge: () => bridge,
      getSettings: () => ({}),
      resolveEmulatorCleanupWorkspaceId: async (selector: string) => selector
    } as unknown as RuntimeEmulatorCommandHost
    const commands = new RuntimeEmulatorCommands(host)

    await expect(commands.emulatorKill({ worktree: 'wt', pane: 'tab-3' })).rejects.toMatchObject({
      code: 'emulator_no_active'
    })
    await expect(commands.emulatorKill({ worktree: 'wt', pane: 'tab-2' })).resolves.toEqual({
      ok: true,
      deviceUdid: 'emulator-5554'
    })
    expect(stopped).toEqual(['emulator-5554'])
    expect(bridge.getActiveForWorktree('wt')?.deviceUdid).toBe('IOS-1')
    expect(bridge.getActiveForWorktree(emulatorBindingKey('wt', 'tab-2'))).toBeNull()
  })
})
