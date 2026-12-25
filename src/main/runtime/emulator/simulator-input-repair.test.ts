import { beforeEach, describe, expect, it, vi } from 'vitest'
import type * as ProcessHost from '@orca/process-host'
import type { EmulatorSessionInfo } from '../../emulator/emulator-types'

const guest = vi.hoisted(() => {
  const commands: string[] = []
  return { commands, onRestart: () => {} }
})

vi.mock('@orca/process-host', async (importOriginal) => ({
  ...(await importOriginal<typeof ProcessHost>()),
  runProcess: async ({ args }: { args: string[] }) => {
    guest.commands.push(args.slice(2).join(' '))
    if (args.includes('kickstart')) {
      guest.onRestart()
    }
    return { code: 0, stdout: '', stderr: '' }
  }
}))

const { EmulatorBridge } = await import('../../emulator/emulator-bridge')
const { SimulatorInputRepair } = await import('./simulator-input-repair')

const session = (deviceUdid: string, helperPid: number): EmulatorSessionInfo => ({
  deviceUdid,
  helperPid,
  backend: 'ios',
  wsUrl: '',
  streamUrl: '',
  axUrl: ''
})

const RESTART = [
  'SIM-A notifyutil -s com.apple.coredevice.dtuhidd.active 0',
  'SIM-A launchctl kickstart -k system/com.apple.backboardd'
]

describe('SimulatorInputRepair', () => {
  let stoppedHelpers: unknown[]
  let ended: string[]

  const start = () => {
    const bridge = new EmulatorBridge()
    vi.spyOn(bridge.listBackends()[0], 'stopHelperForDevice').mockImplementation(
      async (device, options) => {
        stoppedHelpers.push([device, options?.helperPid])
      }
    )
    bridge.registerActiveEmulator('one', session('SIM-A', 1))
    const repair = new SimulatorInputRepair(({ worktreeIds }) => ended.push(...worktreeIds))
    return {
      bridge,
      repairFrom: (worktree: string) =>
        repair.repair(bridge, worktree, { device: 'SIM-A', worktree })
    }
  }

  beforeEach(() => {
    guest.commands = []
    guest.onRestart = () => {}
    stoppedHelpers = []
    ended = []
  })

  it('restarts nothing when the workspace switched simulators after the confirmation', async () => {
    const { bridge, repairFrom } = start()
    bridge.registerActiveEmulator('one', session('SIM-B', 2))

    await expect(repairFrom('one')).rejects.toMatchObject({ code: 'emulator_no_active' })
    expect([guest.commands, stoppedHelpers, ended]).toEqual([[], [], []])
  })

  it('restarts once for overlapping requests and ends the helper they share', async () => {
    const { bridge, repairFrom } = start()
    bridge.registerActiveEmulator('two', session('SIM-A', 1))

    await expect(Promise.all([repairFrom('one'), repairFrom('two')])).resolves.toEqual([
      { reconnect: true },
      { reconnect: true }
    ])
    expect(guest.commands).toEqual(RESTART)
    expect(stoppedHelpers).toEqual([['SIM-A', 1]])
    expect(ended).toEqual(['one', 'two'])
  })

  it('leaves a helper that attached during the restart alone', async () => {
    const { bridge, repairFrom } = start()
    guest.onRestart = () => bridge.registerActiveEmulator('one', session('SIM-A', 9))

    await expect(repairFrom('one')).resolves.toEqual({ reconnect: false })
    expect([stoppedHelpers, ended]).toEqual([[], []])
    expect(bridge.getActiveForWorktree('one')?.helperPid).toBe(9)
  })

  it('does not pull a workspace back after it switched simulators during the restart', async () => {
    const { bridge, repairFrom } = start()
    guest.onRestart = () => bridge.registerActiveEmulator('one', session('SIM-B', 2))

    await expect(repairFrom('one')).resolves.toEqual({ reconnect: false })
    expect(stoppedHelpers).toEqual([['SIM-A', 1]])
    expect(bridge.getActiveForWorktree('one')?.deviceUdid).toBe('SIM-B')
  })
})
