import { describe, expect, it } from 'vitest'
import type { EmulatorBridge } from '../../emulator/emulator-bridge'
import type { EmulatorSessionInfo } from '../../emulator/emulator-types'
import type { RuntimeEmulatorCommandHost } from './runtime-emulator-commands'
import { RuntimeEmulatorAttach } from './runtime-emulator-attach'
import { EmulatorSessionRegistry } from '../../emulator/emulator-session-registry'
import { emulatorBindingKey } from '../../../shared/emulator/emulator-pane-binding'

const agentAndroid: EmulatorSessionInfo = {
  deviceUdid: 'emulator-5554',
  streamUrl: 'scrcpy://emulator-5554',
  wsUrl: '',
  backend: 'android'
}

/** A workspace whose agent attached an Android emulator, whose stream may have exited since;
 *  `late`: the agent attaches only while the desktop's attach is listing devices. */
function agentWorkspace(reusable: boolean, late = false) {
  const stopped: string[] = []
  let agentAttached = !late
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a fake of only the bridge calls attach makes on these paths.
  const bridge = {
    getActiveForWorktree: () => (agentAttached ? agentAndroid : null),
    getReusableActiveForWorktree: async () => (reusable && agentAttached ? agentAndroid : null),
    listAllDevices: async () => {
      agentAttached = true
      return [
        { id: 'IOS-1', name: 'iPhone', backend: 'ios', state: 'booted', isAvailable: true },
        {
          id: 'emulator-5554',
          name: 'Pixel',
          backend: 'android',
          state: 'booted',
          isAvailable: true
        }
      ]
    },
    stopActiveForSwitch: async (worktreeId: string) => void stopped.push(worktreeId),
    acquireHelperForDevice: async () => {
      throw new Error('no device should start')
    }
  } as unknown as EmulatorBridge
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a fake of only the host calls attach makes.
  const host = {
    getSettings: () => ({}),
    resolveEmulatorWorkspaceId: async (selector: string) => selector
  } as unknown as RuntimeEmulatorCommandHost
  const attach = new RuntimeEmulatorAttach(
    host,
    () => bridge,
    () => {}
  )
  return { attach, stopped }
}

describe('a backend-limited emulator attach', () => {
  it.each([true, false])(
    "never switches away another backend's session (stream live: %s)",
    async (reusable) => {
      const { attach, stopped } = agentWorkspace(reusable)

      await expect(
        attach.attach({ worktree: 'wt', backend: 'ios', userInitiated: true })
      ).rejects.toMatchObject({ code: 'emulator_backend_unsupported' })
      await expect(
        attach.attach({ worktree: 'wt', backend: 'ios', device: 'emulator-5554' })
      ).rejects.toMatchObject({ code: 'emulator_backend_unsupported' })
      expect(stopped).toEqual([])
    }
  )

  it("never switches away another backend's session that attached while it was choosing", async () => {
    const { attach, stopped } = agentWorkspace(false, true)

    await expect(attach.attach({ worktree: 'wt', backend: 'ios' })).rejects.toMatchObject({
      code: 'emulator_backend_unsupported'
    })
    expect(stopped).toEqual([])
  })
})

describe('emulator panes of one workspace', () => {
  it('attach, switch and notify independently, even while both attaches are in flight', async () => {
    const registry = new EmulatorSessionRegistry()
    const stopped: string[] = []
    const notified: string[] = []
    const started: (() => void)[] = []
    const devices = ['IOS-1', 'IOS-2', 'emulator-5554'].map((id) => ({
      id,
      name: id,
      backend: id.startsWith('IOS') ? 'ios' : 'android',
      state: 'booted',
      isAvailable: true
    }))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a fake of only the bridge calls attach makes, over the real registry.
    const bridge = {
      getActiveForWorktree: (id: string) => registry.getActiveForWorktree(id),
      getReusableActiveForWorktree: async () => null,
      listAllDevices: async () => devices,
      stopActiveForSwitch: async (id: string) => {
        stopped.push(id)
        registry.unregisterWorktree(id)
      },
      acquireHelperForDevice: async (device: string) => {
        await new Promise<void>((resolve) => started.push(resolve))
        return {
          info: { deviceUdid: device, streamUrl: `http://127.0.0.1/${device}`, wsUrl: '' },
          release: async () => {}
        }
      },
      registerActiveEmulator: (id: string, info: EmulatorSessionInfo) =>
        registry.registerActive(id, info)
    } as unknown as EmulatorBridge
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a fake of only the host calls attach makes.
    const host = {
      getSettings: () => ({}),
      resolveEmulatorWorkspaceId: async (selector: string) => selector
    } as unknown as RuntimeEmulatorCommandHost
    const attach = new RuntimeEmulatorAttach(
      host,
      () => bridge,
      (worktreeId) => void notified.push(worktreeId)
    )
    const pick = (device: string, pane?: string) =>
      attach.attach({ worktree: 'wt', device, userInitiated: true, ...(pane ? { pane } : {}) })
    const settle = async <T>(attaches: Promise<T>[]): Promise<T[]> => {
      while (started.length < attaches.length) {
        await new Promise((resolve) => setTimeout(resolve, 0))
      }
      started.splice(0).forEach((resolve) => resolve())
      return Promise.all(attaches)
    }

    await settle([pick('IOS-1'), pick('emulator-5554', 'tab-2')])
    await settle([pick('IOS-2', 'tab-2')])

    expect(registry.getActiveForWorktree('wt')?.deviceUdid).toBe('IOS-1')
    expect(registry.getActiveForWorktree(emulatorBindingKey('wt', 'tab-2'))?.deviceUdid).toBe(
      'IOS-2'
    )
    expect(stopped).toEqual([
      'wt',
      emulatorBindingKey('wt', 'tab-2'),
      emulatorBindingKey('wt', 'tab-2')
    ])
    expect(notified).toEqual(['wt'])

    // A reloaded pane takes back its own session and never starts one for a binding without it.
    await expect(
      attach.attach({ worktree: 'wt', pane: 'tab-2', reuseOnly: true, userInitiated: true })
    ).resolves.toMatchObject({ attached: false })
    await expect(
      attach.attach({ worktree: 'wt', pane: 'tab-3', reuseOnly: true, userInitiated: true })
    ).resolves.toEqual({ attached: false })
    expect(started).toEqual([])
  })

  it("never hands a reloaded pane another backend's session", async () => {
    const { attach, stopped } = agentWorkspace(true)

    await expect(
      attach.attach({ worktree: 'wt', pane: 'tab-2', reuseOnly: true, backend: 'ios' })
    ).rejects.toMatchObject({ code: 'emulator_backend_unsupported' })
    await expect(
      attach.attach({ worktree: 'wt', pane: 'tab-2', reuseOnly: true, backend: 'android' })
    ).resolves.toMatchObject({ attached: true, info: { deviceUdid: 'emulator-5554' } })
    expect(stopped).toEqual([])
  })
})
