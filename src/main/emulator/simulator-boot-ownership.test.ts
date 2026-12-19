import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as ChildProcess from 'node:child_process'
import type * as NodeOs from 'node:os'
import { SimulatorBootOwnership } from './simulator-boot-ownership'

const UDID = '6F1C2A3B-4D5E-4F60-8172-93A4B5C6D7E8'

/** Fake simctl host: states returned by successive `list` calls, `boot` stderr results, and recorded verbs. */
const simctl = vi.hoisted(
  (): {
    states: string[]
    bootedAt: (string | undefined)[]
    bootResults: (string | null)[]
    commands: string[]
  } => ({
    states: [],
    bootedAt: [],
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
      const lastBootedAt = simctl.bootedAt.length > 1 ? simctl.bootedAt.shift() : simctl.bootedAt[0]
      const devices = {
        'iOS-27-2': [
          {
            name: 'iPhone 17',
            udid: UDID,
            state,
            ...(lastBootedAt ? { lastBootedAt } : {})
          }
        ]
      }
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
    simctl.bootedAt = []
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

  it('drops ownership when an Orca-booted simulator is externally shut down and rebooted before re-attach', async () => {
    const T1 = '2026-12-19T10:00:00Z'
    const T2 = '2026-12-19T10:05:00Z'
    // Initial boot: list(Shutdown) -> boot -> poll(Booted, T1) -> readBootToken(T1)
    // Re-attach after external reboot: list(Booted, T2) -> readBootToken(T2)
    // Guarded shutdown sees ownership cleared.
    simctl.states = ['Shutdown', 'Booted', 'Booted', 'Booted', 'Booted']
    simctl.bootedAt = [undefined, T1, T1, T2, T2]
    simctl.bootResults = [null]
    const ownership = new SimulatorBootOwnership()

    const first = ownership.boot(UDID)
    await vi.runAllTimersAsync()
    await first

    await ownership.boot(UDID)
    await ownership.shutdown(UDID, { onlyIfBootedByOrca: true })

    expect(simctl.commands).not.toContain('shutdown')
  })

  it('keeps ownership across re-attach when the boot instance has not changed', async () => {
    const T1 = '2026-12-19T10:00:00Z'
    simctl.states = ['Shutdown', 'Booted', 'Booted', 'Booted', 'Booted']
    simctl.bootedAt = [undefined, T1, T1, T1, T1]
    simctl.bootResults = [null]
    const ownership = new SimulatorBootOwnership()

    const first = ownership.boot(UDID)
    await vi.runAllTimersAsync()
    await first

    await ownership.boot(UDID)
    await ownership.shutdown(UDID, { onlyIfBootedByOrca: true })

    expect(simctl.commands).toContain('shutdown')
  })

  it('refreshes ownership token when Orca reboots a simulator it owns', async () => {
    const T1 = '2026-12-19T10:00:00Z'
    const T2 = '2026-12-19T10:02:00Z'
    simctl.states = ['Shutdown', 'Booted', 'Booted', 'Shutdown', 'Booted', 'Booted', 'Booted']
    simctl.bootedAt = [undefined, T1, T1, T1, T2, T2, T2]
    simctl.bootResults = [null, null]
    const ownership = new SimulatorBootOwnership()

    const first = ownership.boot(UDID)
    await vi.runAllTimersAsync()
    await first

    const rebooted = ownership.reboot(UDID)
    await vi.runAllTimersAsync()
    await rebooted

    simctl.commands = []
    await ownership.shutdown(UDID, { onlyIfBootedByOrca: true })

    expect(simctl.commands).toContain('shutdown')
  })
})
