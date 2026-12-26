import { beforeEach, describe, expect, it, vi } from 'vitest'
import { EmulatorBridge } from '../../emulator/emulator-bridge'
import type * as SimctlSimulatorDevices from '../../emulator/simctl-simulator-devices'
import type * as ServeSimExecution from '../../emulator/serve-sim-execution'
import type { RuntimeEmulatorCommandHost } from './runtime-emulator-commands'
import { RuntimeEmulatorAttach } from './runtime-emulator-attach'
// Loaded up front: the code under test imports it lazily, and a cold load outlasts the wait.
import './runtime-emulator-commands'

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
  ensureSimulatorBooted: async (udid: string, onBootStarted: () => void) => {
    if (sim.booted.has(udid)) {
      return
    }
    sim.booted.add(udid)
    onBootStarted()
    await sim.bootPolled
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

function fakeHost(resolveWorkspace = async (selector: string) => selector) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a fake of only the host calls attach makes.
  return {
    getSettings: () => ({}),
    resolveEmulatorWorkspaceId: resolveWorkspace
  } as unknown as RuntimeEmulatorCommandHost
}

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
})
