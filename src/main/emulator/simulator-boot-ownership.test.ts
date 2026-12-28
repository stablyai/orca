import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as ChildProcess from 'node:child_process'
import type * as NodeOs from 'node:os'
import { SimulatorBootOwnership } from './simulator-boot-ownership'
import { IosEmulatorBackend } from './backends/ios-emulator-backend'
import { EmulatorBridge } from './emulator-bridge'
import { resolveEmulatorOpeningPreference } from './emulator-opening-preference'
import { assertExactRunningDevice } from './sensitive-text-input'
import { resolveSimulatorUdid, selectSimulatorDevice } from './simctl-simulator-devices'

const UDID = '6F1C2A3B-4D5E-4F60-8172-93A4B5C6D7E8'

/** Fake simctl host: states returned by successive `list` calls, `boot` stderr results, and recorded verbs. */
const simctl = vi.hoisted(
  (): {
    states: string[]
    bootResults: (string | null)[]
    commands: string[]
  } => ({
    states: [],
    bootResults: [],
    commands: []
  })
)

vi.mock('node:os', async (importOriginal) => ({
  ...(await importOriginal<typeof NodeOs>()),
  platform: () => 'darwin'
}))

vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof ChildProcess>()),
  execFile: (
    _file: string,
    args: string[],
    _options: unknown,
    callback: (error: Error | null, stdout: string, stderr: string) => void
  ) => {
    const verb = args[1]
    simctl.commands.push(verb)
    if (verb === 'list') {
      const state = simctl.states.length > 1 ? simctl.states.shift() : simctl.states[0]
      const devices = { 'iOS-27-2': [{ name: 'iPhone 17', udid: UDID, state }] }
      callback(null, JSON.stringify({ devices }), '')
    } else if (verb === 'boot') {
      const stderr =
        simctl.bootResults.length > 1 ? simctl.bootResults.shift() : simctl.bootResults[0]
      if (stderr) {
        callback(new Error(`Command failed: xcrun simctl boot ${UDID}\n${stderr}`), '', stderr)
      } else {
        callback(null, '', '')
      }
    } else {
      callback(null, '', '')
    }
  }
}))

describe('SimulatorBootOwnership', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    simctl.states = []
    simctl.bootResults = []
    simctl.commands = []
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it.each([
    { scenario: 'already Booting at list', initialState: 'Booting' },
    {
      scenario: 'Shutdown at list but externally Booting before simctl boot',
      initialState: 'Shutdown'
    }
  ])('leaves running an externally started simulator ($scenario)', async ({ initialState }) => {
    simctl.states = [initialState, 'Booted']
    simctl.bootResults = ['Unable to boot device in current state: Booting']
    const ownership = new SimulatorBootOwnership()

    const attached = ownership.boot(UDID)
    await vi.runAllTimersAsync()
    await attached
    await ownership.shutdown(UDID, { onlyIfBootedByOrca: true })

    expect(simctl.commands).not.toContain('shutdown')
  })

  it('keeps Orca as owner when a second attach arrives while Orca is booting the simulator', async () => {
    simctl.states = ['Shutdown', 'Booting', 'Booted']
    simctl.bootResults = [null, 'Unable to boot device in current state: Booting']
    const ownership = new SimulatorBootOwnership()

    const first = ownership.boot(UDID)
    const second = ownership.boot(UDID)
    await vi.runAllTimersAsync()
    await Promise.all([first, second])
    await ownership.shutdown(UDID, { onlyIfBootedByOrca: true })

    expect(simctl.commands).toContain('shutdown')
  })

  it('normalizes lowercase iOS simulator UDIDs across boot ownership, resolution, session reuse, and exact-device checks', async () => {
    const lowerUdid = UDID.toLowerCase()
    simctl.states = ['Shutdown', 'Booted', 'Booted']
    simctl.bootResults = [null]
    const ownership = new SimulatorBootOwnership()

    expect(
      await resolveSimulatorUdid(lowerUdid, {
        command: 'serve-sim',
        baseArgs: [],
        usesElectronAsNode: false
      })
    ).toBe(UDID)
    expect(
      selectSimulatorDevice(
        [{ name: 'iPhone 17', udid: UDID, state: 'Booted', runtime: 'iOS-27-2' }],
        lowerUdid
      )?.udid
    ).toBe(UDID)

    const booted = ownership.boot(lowerUdid)
    await vi.runAllTimersAsync()
    await booted
    await ownership.shutdown(UDID, { onlyIfBootedByOrca: true })
    expect(simctl.commands).toContain('shutdown')

    const backend = new IosEmulatorBackend()
    expect(await backend.ownsDevice(lowerUdid)).toBe(true)
    await expect(assertExactRunningDevice(backend, lowerUdid)).resolves.toBeUndefined()
    await expect(assertExactRunningDevice(backend, 'iPhone 17')).rejects.toThrow(/--text-stdin/)

    expect(
      resolveEmulatorOpeningPreference(
        {
          mobileEmulatorOpeningMode: 'specific',
          mobileEmulatorDefaultDeviceUdid: lowerUdid,
          mobileEmulatorRecentDevices: []
        },
        await backend.listDevices()
      )
    ).toEqual({ device: UDID })

    const bridge = new EmulatorBridge({ waitForEndpointReady: async () => true })
    bridge.registerActiveEmulator('wt1', {
      deviceUdid: UDID,
      wsUrl: 'ws://127.0.0.1:9000',
      streamUrl: 'http://127.0.0.1:9000/stream.mjpeg',
      backend: 'ios'
    })
    expect(await bridge.worktreesUsing({ device: lowerUdid })).toEqual(['wt1'])
  })
})
