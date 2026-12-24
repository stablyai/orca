import { expect, it } from 'vitest'
import { OrcaRuntimeService } from '../../orca-runtime'

class CommandStartRuntime extends OrcaRuntimeService {
  get trackedCommandStarts(): number {
    return this.commandStartedAtByPtyId.size
  }
  get alternateScreenFlagged(): number {
    return this.alternateScreenCommands.has('pty-1') ? 1 : 0
  }
}

it('forgets when a PTY’s command started once the PTY exits', async () => {
  const runtime = new CommandStartRuntime()
  runtime.onPtyData('pty-1', '\x1b]133;C\x07', 1)
  expect(runtime.trackedCommandStarts).toBe(1)

  await runtime.onPtyExit('pty-1', 0)
  expect(runtime.trackedCommandStarts).toBe(0)
})

it('flags a command that enters the alternate screen only until the next start, finish or exit', async () => {
  const runtime = new CommandStartRuntime()
  runtime.onPtyData('pty-1', '\x1b]133;C\x07\x1b[?1049h', 1)
  expect(runtime.alternateScreenFlagged).toBe(1)

  runtime.onPtyData('pty-1', '\x1b]133;D;0\x07', 2)
  expect(runtime.alternateScreenFlagged).toBe(0)

  runtime.onPtyData('pty-1', '\x1b]133;C\x07', 3)
  expect(runtime.alternateScreenFlagged).toBe(0)

  runtime.onPtyData('pty-1', '\x1b[?1049h', 4)
  expect(runtime.alternateScreenFlagged).toBe(1)
  // A new command starts unflagged, with no D in between.
  runtime.onPtyData('pty-1', '\x1b]133;C\x07', 5)
  expect(runtime.alternateScreenFlagged).toBe(0)

  runtime.onPtyData('pty-1', '\x1b[?1049h', 6)
  await runtime.onPtyExit('pty-1', 0)
  expect(runtime.alternateScreenFlagged).toBe(0)
  expect(runtime.trackedCommandStarts).toBe(0)
})

it('detects an alternate-screen enable split across chunks, but never across a start, finish or exit', async () => {
  const runtime = new CommandStartRuntime()
  runtime.onPtyData('pty-1', '\x1b]133;C\x07\x1b[?10', 1)
  runtime.onPtyData('pty-1', '49h', 2)
  expect(runtime.alternateScreenFlagged).toBe(1)

  // A half-written enable from the previous command must not join the next command's bytes.
  runtime.onPtyData('pty-1', '\x1b]133;C\x07\x1b[?10', 3)
  runtime.onPtyData('pty-1', '\x1b]133;C\x07', 4)
  runtime.onPtyData('pty-1', '49h', 5)
  expect(runtime.alternateScreenFlagged).toBe(0)

  runtime.onPtyData('pty-1', '\x1b[?10', 6)
  runtime.onPtyData('pty-1', '\x1b]133;D;0\x07', 7)
  runtime.onPtyData('pty-1', '\x1b]133;C\x07', 8)
  runtime.onPtyData('pty-1', '49h', 9)
  expect(runtime.alternateScreenFlagged).toBe(0)

  runtime.onPtyData('pty-1', '\x1b[?10', 10)
  await runtime.onPtyExit('pty-1', 0)
  runtime.onPtyData('pty-1', '\x1b]133;C\x07', 11)
  runtime.onPtyData('pty-1', '49h', 12)
  expect(runtime.alternateScreenFlagged).toBe(0)
})

it('drops a half-written alternate-screen enable across an output gap, keeping an established flag', () => {
  const runtime = new CommandStartRuntime()
  runtime.onPtyData('pty-1', '\x1b]133;C\x07\x1b[?10', 1)
  runtime.notePtyDataGap('pty-1')
  runtime.onPtyData('pty-1', '49h', 2)
  expect(runtime.alternateScreenFlagged).toBe(0)

  runtime.onPtyData('pty-1', '\x1b[?1049h', 3)
  runtime.notePtyDataGap('pty-1')
  expect(runtime.alternateScreenFlagged).toBe(1)
})
