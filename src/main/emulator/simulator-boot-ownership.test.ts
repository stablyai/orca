import { afterEach, expect, it, vi } from 'vitest'
import type * as ChildProcess from 'node:child_process'
import type * as NodeOs from 'node:os'
import { SimulatorBootOwnership } from './simulator-boot-ownership'

const UDID = '6F1C2A3B-4D5E-4F60-8172-93A4B5C6D7E8'

/** simctl for one simulator: the states its lists report in turn, and each command Orca ran. */
const simctl = vi.hoisted((): { states: string[]; commands: string[] } => ({
  states: [],
  commands: []
}))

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
    simctl.commands.push(args[1])
    if (args[1] === 'list') {
      const state = simctl.states.length > 1 ? simctl.states.shift() : simctl.states[0]
      const devices = { 'iOS-27-2': [{ name: 'iPhone 17', udid: UDID, state }] }
      callback(null, JSON.stringify({ devices }), '')
    } else if (args[1] === 'boot') {
      callback(new Error('Unable to boot device in current state: Booting'), '', '')
    } else {
      callback(null, '', '')
    }
  }
}))

afterEach(() => {
  vi.useRealTimers()
})

it('leaves running a simulator the user was still booting when Orca attached it', async () => {
  vi.useFakeTimers()
  // The user's own boot is in progress at attach and finishes while Orca waits for it.
  simctl.states = ['Booting', 'Booted']
  const ownership = new SimulatorBootOwnership()

  const attached = ownership.boot(UDID)
  await vi.runAllTimersAsync()
  await attached
  // A device switch, pane close or quit ends the session.
  await ownership.shutdown(UDID, { onlyIfBootedByOrca: true })

  expect(simctl.commands).not.toContain('shutdown')
})
