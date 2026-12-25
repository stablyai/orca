import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AndroidEmulatorBackend } from '../../emulator/backends/android-emulator-backend'
import { EmulatorBridge } from '../../emulator/emulator-bridge'
import { resolveDefaultAttachDevice } from '../../emulator/emulator-default-attach-device'
import type { EmulatorSessionInfo } from '../../emulator/emulator-types'
import type * as SimctlSimulatorDevices from '../../emulator/simctl-simulator-devices'
import type * as ServeSimExecution from '../../emulator/serve-sim-execution'
import {
  RuntimeEmulatorCommands,
  type RuntimeEmulatorCommandHost
} from './runtime-emulator-commands'
import { RuntimeEmulatorAttach } from './runtime-emulator-attach'
import { setRuntimeDesktopSurface } from '../construction/runtime-desktop-surface'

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
  resolveSimulatorUdid: async (device: string) => device.replace('iPhone ', 'SIM-'),
  listRunningSimulatorUdids: async () => [...sim.booted],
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
    isDeviceOccupiedByOther: () => false,
    occupancy: { holdDevice: async (device: string) => ({ device, release: () => {} }) },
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

  it('tells the window which workspaces lost their simulator to a CLI shutdown or kill', async () => {
    const ios = iosHost([])
    await ios.attach.attach({ worktree: 'wt1', device: 'SIM-A' })
    await ios.attach.attach({ worktree: 'wt2', device: 'SIM-A' })
    await ios.attach.attach({ worktree: 'wt3', device: 'SIM-B' })
    await ios.attach.attach({ worktree: 'wt4', device: 'SIM-C' })
    const sent: unknown[] = []
    setRuntimeDesktopSurface({
      showNotification: () => false,
      hasWindow: () => true,
      hasLiveRenderer: () => true,
      sendToWindow: (_windowId, channel, payload) => {
        sent.push([channel, payload])
        return true
      },
      requestRenderer: () => Promise.reject(new Error('no request expected'))
    })
    const host: RuntimeEmulatorCommandHost = {
      getEmulatorBridge: () => ios.bridge,
      resolveEmulatorWorkspaceId: async (selector) => selector,
      resolveEmulatorCleanupWorkspaceId: async (selector) => selector,
      getAuthoritativeWindowId: () => 1,
      getSettings: () => ({})
    }
    const commands = new RuntimeEmulatorCommands(host)

    try {
      await commands.emulatorShutdown({ device: 'SIM-A', worktree: 'wt3', force: true })
      await commands.emulatorKill({ worktree: 'wt3' })
    } finally {
      setRuntimeDesktopSurface(null)
    }

    expect(sent).toEqual([
      ['emulator:session-ended', { worktreeId: 'wt1', deviceUdid: 'SIM-A', deviceStopped: true }],
      ['emulator:session-ended', { worktreeId: 'wt2', deviceUdid: 'SIM-A', deviceStopped: true }],
      ['emulator:session-ended', { worktreeId: 'wt3', deviceUdid: 'SIM-B', deviceStopped: false }]
    ])
    expect(ios.bridge.getActiveForWorktree('wt4')?.deviceUdid).toBe('SIM-C')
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

describe('an exclusive emulator attach', () => {
  const inUse = { code: 'emulator_device_in_use' }
  const listed = (ids: string[]) =>
    ids.map((id) => ({
      id,
      name: id.replace('SIM-', 'iPhone '),
      backend: 'ios' as const,
      state: sim.booted.has(id) ? ('booted' as const) : ('shutdown' as const),
      detail: 'iOS 26',
      isAvailable: true
    }))
  beforeEach(() => {
    sim.bootPolled = Promise.resolve()
    sim.poweredOff = []
    sim.stoppedHelpers = []
  })

  it('refuses a device another workspace holds, also one the caller already shares', async () => {
    const { attach, bridge } = iosHost(['SIM-A', 'SIM-B'])
    await attach.attach({ worktree: 'wt1', device: 'SIM-A' })
    await attach.attach({ worktree: 'wt2', device: 'SIM-B' })
    await attach.attach({ worktree: 'wt3', device: 'SIM-A' })

    for (const worktree of ['wt2', 'wt3']) {
      await expect(
        attach.attach({ worktree, device: 'iPhone A', exclusive: true })
      ).rejects.toMatchObject(inUse)
    }

    expect(bridge.getActiveForWorktree('wt1')?.deviceUdid).toBe('SIM-A')
    expect(bridge.getActiveForWorktree('wt2')?.deviceUdid).toBe('SIM-B')
    expect(sim.stoppedHelpers).toEqual([])
  })

  it('takes over a simulator that was shut down outside Orca', async () => {
    const { attach, bridge } = iosHost(['SIM-A'])
    await attach.attach({ worktree: 'wt1', device: 'SIM-A' })
    sim.booted.delete('SIM-A')

    await attach.attach({ worktree: 'wt2', device: 'SIM-A', exclusive: true })

    expect(bridge.getActiveForWorktree('wt2')?.deviceUdid).toBe('SIM-A')
    expect(bridge.getActiveForWorktree('wt1')).toBeNull()
  })

  it('leaves the loser of a race between a name and a UDID its previous session', async () => {
    const bootPolled = Promise.withResolvers<void>()
    const { attach, bridge } = iosHost(['SIM-B'])
    await attach.attach({ worktree: 'wt2', device: 'SIM-B' })
    sim.bootPolled = bootPolled.promise

    const winner = attach.attach({ worktree: 'wt1', device: 'iPhone A', exclusive: true })
    await vi.waitFor(() => expect(sim.booted.has('SIM-A')).toBe(true))
    await expect(
      attach.attach({ worktree: 'wt2', device: 'SIM-A', exclusive: true })
    ).rejects.toMatchObject(inUse)
    bootPolled.resolve()
    await winner

    expect(bridge.getActiveForWorktree('wt1')?.deviceUdid).toBe('SIM-A')
    expect(bridge.getActiveForWorktree('wt2')?.deviceUdid).toBe('SIM-B')
    expect(sim.stoppedHelpers).toEqual([])
  })

  it('gives workspaces that name no device a booted one, then a shut down one, then refuses', async () => {
    const { attach, bridge } = iosHost(['SIM-A', 'SIM-B'])
    vi.spyOn(bridge, 'listAllDevices').mockImplementation(async () =>
      listed(['SIM-C', 'SIM-A', 'SIM-B'])
    )

    const attached = await Promise.all(
      ['wt1', 'wt2'].map((worktree) => attach.attach({ worktree, exclusive: true }))
    )
    expect(attached.map(({ info }) => info?.deviceUdid).sort()).toEqual(['SIM-A', 'SIM-B'])

    await attach.attach({ worktree: 'wt3', exclusive: true })
    expect(bridge.getActiveForWorktree('wt3')?.deviceUdid).toBe('SIM-C')
    await expect(attach.attach({ worktree: 'wt4', exclusive: true })).rejects.toMatchObject(inUse)
  })

  it('sees an Android emulator as one device by serial and AVD name, and starts it as named', async () => {
    const android = new AndroidEmulatorBackend({
      sdk: { adb: 'adb', emulator: null, sdkRoot: null },
      runner: async (_program, args) => ({
        code: 0,
        stderr: '',
        stdout: args.includes('avd')
          ? 'Pixel\nOK\n'
          : 'List of devices attached\nemulator-5554\tdevice\n'
      })
    })

    expect(await android.resolveAttachTarget('Pixel')).toEqual({
      device: 'Pixel',
      ids: ['emulator-5554', 'Pixel']
    })
    expect((await android.resolveAttachTarget('emulator-5554')).ids).toContain('Pixel')
  })
})

describe('stopping a simulator other workspaces share', () => {
  function commandsFor({ attach, bridge }: ReturnType<typeof iosHost>) {
    const share = (worktree: string) => attach.attach({ worktree, device: 'SIM-A' })
    const commands = new RuntimeEmulatorCommands({
      getEmulatorBridge: () => bridge,
      resolveEmulatorWorkspaceId: async (selector) => selector,
      resolveEmulatorCleanupWorkspaceId: async (selector) => selector,
      getAuthoritativeWindowId: () => 1,
      getSettings: () => ({})
    })
    return { bridge, share, commands }
  }
  beforeEach(() => {
    sim.poweredOff = []
    sim.stoppedHelpers = []
  })

  it('detaches one workspace per kill and stops the helper with the last', async () => {
    const { bridge, share, commands } = commandsFor(iosHost(['SIM-A']))
    await share('wt1')
    await share('wt2')

    await expect(commands.emulatorKill({ worktree: 'wt3', device: 'SIM-A' })).rejects.toMatchObject(
      { code: 'emulator_device_in_use' }
    )
    await commands.emulatorKill({ worktree: 'wt1' })
    expect(sim.stoppedHelpers).toEqual([])
    expect(bridge.getActiveForWorktree('wt1')).toBeNull()
    expect(bridge.getActiveForWorktree('wt2')?.deviceUdid).toBe('SIM-A')

    await commands.emulatorKill({ worktree: 'wt2' })
    expect(sim.stoppedHelpers).toEqual(['SIM-A'])
  })

  it('stops the helper when the last two workspaces kill at once', async () => {
    const { bridge, share, commands } = commandsFor(iosHost(['SIM-A']))
    await share('wt1')
    await share('wt2')

    await Promise.all(['wt1', 'wt2'].map((worktree) => commands.emulatorKill({ worktree })))

    expect(sim.stoppedHelpers).toEqual(['SIM-A'])
    expect(bridge.isDeviceOccupiedByOther(undefined, 'SIM-A')).toBe(false)
  })

  it('refuses a shutdown while another workspace is attached, unless forced', async () => {
    const { bridge, share, commands } = commandsFor(iosHost(['SIM-A']))
    await share('wt1')
    await share('wt2')

    await expect(commands.emulatorShutdown({ worktree: 'wt1' })).rejects.toMatchObject({
      code: 'emulator_device_in_use'
    })
    expect(sim.poweredOff).toEqual([])
    expect(bridge.getActiveForWorktree('wt1')?.deviceUdid).toBe('SIM-A')

    await commands.emulatorShutdown({ worktree: 'wt1', force: true })
    expect(sim.poweredOff).toEqual(['SIM-A'])
    expect(bridge.getActiveForWorktree('wt2')).toBeNull()
  })
})

describe('default emulator attach device selection', () => {
  it.each([
    {
      other: 'a free iPhone is booted',
      device: { id: 'SIM-B', name: 'iPhone 16', backend: 'ios', state: 'booted' },
      picked: 'SIM-B'
    },
    {
      other: 'a free iPhone is shut down',
      device: { id: 'SIM-B', name: 'iPhone 16', backend: 'ios', state: 'shutdown' },
      picked: 'SIM-A'
    },
    {
      other: 'a physical Android phone is connected',
      device: {
        id: 'R5CT1234',
        name: 'Pixel 9',
        backend: 'android',
        state: 'booted',
        detail: 'device'
      },
      picked: 'SIM-A'
    }
  ] as const)(
    'picks $picked when another workspace uses the booted SIM-A and $other',
    async ({ device, picked }) => {
      const { attach, bridge } = iosHost(['SIM-A'])
      vi.spyOn(bridge, 'listAllDevices').mockResolvedValue([
        { id: 'SIM-A', name: 'iPhone 16 Pro', backend: 'ios', state: 'booted', isAvailable: true },
        { ...device, isAvailable: true }
      ])

      await attach.attach({ worktree: 'wt1', device: 'SIM-A' })
      await attach.attach({ worktree: 'wt2' })

      expect(bridge.getActiveForWorktree('wt1')?.deviceUdid).toBe('SIM-A')
      expect(bridge.getActiveForWorktree('wt2')?.deviceUdid).toBe(picked)
    }
  )

  it('shares a busy Android emulator, since closing the pane would power off a free one', async () => {
    const emulator = (id: string) => ({
      id,
      name: 'Pixel 9',
      backend: 'android' as const,
      state: 'booted' as const,
      detail: 'emulator',
      isAvailable: true
    })
    const picked = await resolveDefaultAttachDevice(
      { listAllDevices: async () => [emulator('emulator-5554'), emulator('emulator-5556')] },
      { isOccupied: (id) => id === 'emulator-5554' }
    )
    expect(picked).toBe('emulator-5554')
  })
})
