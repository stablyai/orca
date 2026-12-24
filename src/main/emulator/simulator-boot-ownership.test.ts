import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as ChildProcess from 'node:child_process'
import type * as NodeOs from 'node:os'
import { setConfiguredSimulatorBootCommand } from './simulator-boot-command'
import { SimulatorBootOwnership } from './simulator-boot-ownership'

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
    setConfiguredSimulatorBootCommand(null)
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

  it.each([
    { result: 'booted the simulator', state: 'Booted', owned: true },
    { result: 'refused to boot it', state: 'Shutdown', owned: false }
  ])('after a boot command that $result and then failed', async ({ state, owned }) => {
    simctl.states = ['Shutdown', state]
    setConfiguredSimulatorBootCommand(`"${process.execPath}" -e "process.exit(1)"`)
    const ownership = new SimulatorBootOwnership()

    await expect(ownership.boot(UDID)).rejects.toThrow('boot command')
    await ownership.shutdown(UDID, { onlyIfBootedByOrca: true })

    expect(simctl.commands.includes('shutdown')).toBe(owned)
  })

  it('does not claim a simulator the user boots after a command that booted nothing', async () => {
    simctl.states = ['Shutdown']
    setConfiguredSimulatorBootCommand(`"${process.execPath}" -e 0`)
    const ownership = new SimulatorBootOwnership()

    const failure = ownership.boot(UDID).catch((reason: unknown) => String(reason))
    // Polling starts once the real command exits; only then may the fake clock run ahead.
    await vi.waitFor(() => expect(simctl.commands.length).toBeGreaterThan(1), { timeout: 10_000 })
    await vi.runAllTimersAsync()
    expect(await failure).toContain('did not finish booting')

    simctl.states = ['Booted']
    await ownership.boot(UDID)
    await ownership.shutdown(UDID, { onlyIfBootedByOrca: true })

    expect(simctl.commands).not.toContain('shutdown')
  })

  it('gives an attach that overlaps the boot command the same failure', async () => {
    simctl.states = ['Shutdown', 'Booted']
    setConfiguredSimulatorBootCommand(`"${process.execPath}" -e "process.exit(1)"`)
    const ownership = new SimulatorBootOwnership()

    const first = ownership.boot(UDID)
    // The command is running and `list` already says Booted.
    await vi.waitFor(() => expect(simctl.commands).toEqual(['list']))
    const second = ownership.boot(UDID)

    await expect(first).rejects.toThrow('boot command')
    await expect(second).rejects.toThrow('boot command')
  })

  it('does not blame a command that never ran for a simulator already Booting', async () => {
    simctl.states = ['Booting']
    setConfiguredSimulatorBootCommand('/usr/bin/false')
    const ownership = new SimulatorBootOwnership()

    const failure = ownership.boot(UDID).catch((reason: unknown) => String(reason))
    await vi.runAllTimersAsync()

    expect(await failure).toContain('did not finish booting')
    expect(await failure).not.toContain('boot command')
  })
})
