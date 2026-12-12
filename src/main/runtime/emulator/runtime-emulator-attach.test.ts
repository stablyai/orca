import { beforeEach, describe, expect, it, vi } from 'vitest'
import { EmulatorBridge } from '../../emulator/emulator-bridge'
import type { EmulatorSessionInfo } from '../../emulator/emulator-types'
import type * as SimctlSimulatorDevices from '../../emulator/simctl-simulator-devices'
import type * as ServeSimExecution from '../../emulator/serve-sim-execution'
import type { RuntimeEmulatorCommandHost } from './runtime-emulator-commands'
import { RuntimeEmulatorAttach } from './runtime-emulator-attach'
import { EmulatorSessionRegistry } from '../../emulator/emulator-session-registry'
import { emulatorBindingKey } from '../../../shared/emulator/emulator-pane-binding'

/** The simctl/serve-sim boundary: which simulators are booted, and what Orca did to them. */
const sim = vi.hoisted(() => ({
  booted: new Set<string>(),
  /** A boot reads Booted before simctl's poll lets the booting attach go on. */
  bootPolled: Promise.resolve(),
  poweredOff: new Array<string>(),
  stoppedHelpers: new Array<string>()
}))

vi.mock('../../emulator/simctl-simulator-devices', async (importOriginal) => ({
  ...(await importOriginal<typeof SimctlSimulatorDevices>()),
  resolveSimulatorUdid: async (device: string) => device,
  ensureSimulatorBooted: async (udid: string) => {
    if (sim.booted.has(udid)) {
      return false
    }
    sim.booted.add(udid)
    await sim.bootPolled
    return true
  },
  shutdownSimulatorDevice: async (udid: string) => {
    sim.booted.delete(udid)
    sim.poweredOff.push(udid)
  }
}))

vi.mock('../../emulator/serve-sim-execution', async (importOriginal) => ({
  ...(await importOriginal<typeof ServeSimExecution>()),
  resolveServeSimExecutable: () => ({
    command: 'serve-sim',
    baseArgs: [],
    usesElectronAsNode: false
  }),
  execServeSimCommand: async (_executable: unknown, args: string[]) =>
    args[0] === '--detach'
      ? { device: args.at(-1), wsUrl: `ws://127.0.0.1/${args.at(-1)}`, url: 'http://127.0.0.1' }
      : undefined
}))

vi.mock('../../emulator/serve-sim-helper-processes', () => ({
  listServeSimHelperProcessesForDevice: async () => [{ pid: 1, command: 'serve-sim' }],
  killServeSimHelperProcessesForDevice: async (udid: string) => void sim.stoppedHelpers.push(udid)
}))

vi.mock('../../emulator/simulator-app-visibility', () => ({
  hideNativeSimulatorApp: async () => {}
}))

const agentAndroid: EmulatorSessionInfo = {
  deviceUdid: 'emulator-5554',
  streamUrl: 'scrcpy://emulator-5554',
  wsUrl: '',
  backend: 'android'
}

function fakeHost(resolveWorkspace = async (selector: string) => selector) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a fake of only the host calls attach makes.
  return {
    getSettings: () => ({}),
    resolveEmulatorWorkspaceId: resolveWorkspace
  } as unknown as RuntimeEmulatorCommandHost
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
  const attach = new RuntimeEmulatorAttach(
    fakeHost(),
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

/** A real bridge and iOS backend over the faked simctl/serve-sim boundary above. */
function iosHost(userBooted: string[], resolveWorkspace = async (selector: string) => selector) {
  sim.booted = new Set(userBooted)
  const bridge = new EmulatorBridge({ waitForEndpointReady: async () => true })
  const ios = bridge.listBackends().find((backend) => backend.kind === 'ios')
  if (!ios) {
    throw new Error('the bridge has no iOS backend')
  }
  // Hosts other than macOS would route these simulator ids to the Android backend.
  vi.spyOn(ios, 'ownsDevice').mockResolvedValue(true)
  const attach = new RuntimeEmulatorAttach(
    fakeHost(resolveWorkspace),
    () => bridge,
    () => {}
  )
  return { attach, bridge }
}

describe('ending an iOS simulator session', () => {
  beforeEach(() => {
    sim.bootPolled = Promise.resolve()
    sim.poweredOff = []
    sim.stoppedHelpers = []
  })

  it.each([
    { userBooted: ['SIM-A', 'SIM-B'], poweredOff: [] },
    { userBooted: ['SIM-B'], poweredOff: ['SIM-A'] }
  ])(
    'powers off the previous simulator on a switch only when Orca booted it (user booted: $userBooted)',
    async ({ userBooted, poweredOff }) => {
      const ios = iosHost(userBooted)

      await ios.attach.attach({ worktree: 'wt', device: 'SIM-A' })
      await ios.attach.attach({ worktree: 'wt', device: 'SIM-B' })

      expect(sim.stoppedHelpers).toEqual(['SIM-A'])
      expect(sim.poweredOff).toEqual(poweredOff)
      expect(ios.bridge.getActiveForWorktree('wt')?.deviceUdid).toBe('SIM-B')
    }
  )

  it('powers off only the simulators Orca booted when their pane closes or Orca quits', async () => {
    const ios = iosHost(['SIM-A', 'SIM-B'])
    await ios.attach.attach({ worktree: 'wt1', device: 'SIM-A' })
    await ios.attach.attach({ worktree: 'wt2', device: 'SIM-C' })
    await ios.attach.attach({ worktree: 'wt3', device: 'SIM-B' })
    await ios.attach.attach({ worktree: 'wt4', device: 'SIM-D' })

    await ios.bridge.shutdownActiveManagedForWorktree('wt1')
    await ios.bridge.shutdownActiveManagedForWorktree('wt2')
    expect(sim.poweredOff).toEqual(['SIM-C'])

    await ios.bridge.destroyAllSessions()
    expect(sim.stoppedHelpers.sort()).toEqual(['SIM-A', 'SIM-B', 'SIM-C', 'SIM-D'])
    expect(sim.poweredOff).toEqual(['SIM-C', 'SIM-D'])
  })

  it.each([
    { reattach: 'another workspace attaches it', kill: false, worktree: 'wt2' },
    { reattach: 'its helper is killed and it is attached again', kill: true, worktree: 'wt1' }
  ])('keeps Orca as the owner of a simulator it booted when $reattach', async (row) => {
    const ios = iosHost([])
    await ios.attach.attach({ worktree: 'wt1', device: 'SIM-A' })
    if (row.kill) {
      await ios.bridge.kill('SIM-A', 'wt1')
    }
    await ios.attach.attach({ worktree: row.worktree, device: 'SIM-A' })

    await ios.bridge.shutdownActiveManagedForWorktree('wt1')
    await ios.bridge.shutdownActiveManagedForWorktree('wt2')

    expect(sim.poweredOff).toEqual(['SIM-A'])
  })

  it('powers off a simulator two workspaces attached while Orca was booting it once both panes close', async () => {
    const bootPolled = Promise.withResolvers<void>()
    const firstAttached = Promise.withResolvers<void>()
    let secondResolves = 0
    // The second attach finds the simulator Booted while the first still polls it, and registers last.
    const ios = iosHost([], async (selector) => {
      if (selector === 'wt2' && ++secondResolves === 2) {
        await firstAttached.promise
      }
      return selector
    })
    sim.bootPolled = bootPolled.promise

    const first = ios.attach.attach({ worktree: 'wt1', device: 'SIM-A' })
    await vi.waitFor(() => expect(sim.booted.has('SIM-A')).toBe(true))
    const second = ios.attach.attach({ worktree: 'wt2', device: 'SIM-A' })
    await vi.waitFor(() => expect(secondResolves).toBe(2))
    bootPolled.resolve()
    await first
    firstAttached.resolve()
    await second

    await ios.bridge.shutdownActiveManagedForWorktree('wt1')
    expect(sim.poweredOff).toEqual([])
    await ios.bridge.shutdownActiveManagedForWorktree('wt2')
    expect(sim.poweredOff).toEqual(['SIM-A'])
  })

  it('leaves a simulator the user booted running when its workspace changes mid-attach', async () => {
    let resolves = 0
    const ios = iosHost(['SIM-A'], async (selector) => (++resolves === 1 ? selector : 'other'))

    await expect(ios.attach.attach({ worktree: 'wt', device: 'SIM-A' })).rejects.toMatchObject({
      code: 'emulator_no_active'
    })

    expect(sim.stoppedHelpers).toEqual(['SIM-A'])
    expect(sim.poweredOff).toEqual([])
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
      getReusableActiveForWorktree: async (id: string, device?: string) => {
        const active = registry.getActiveForWorktree(id)
        return device && active?.deviceUdid !== device ? null : active
      },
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
    ).resolves.toMatchObject({ attached: true, info: { deviceUdid: 'IOS-2' } })
    await expect(
      attach.attach({ worktree: 'wt', pane: 'tab-2', reuseOnly: true, device: 'IOS-1' })
    ).resolves.toEqual({ attached: false })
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
