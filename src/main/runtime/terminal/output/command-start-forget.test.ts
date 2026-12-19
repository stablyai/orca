import { expect, it } from 'vitest'
import { OrcaRuntimeService } from '../../orca-runtime'

class CommandStartRuntime extends OrcaRuntimeService {
  get trackedCommandStarts(): number {
    return this.commandStartedAtByPtyId.size
  }
  get alternateScreenCommands(): number {
    return this.alternateScreenCommandPtyIds.size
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
  expect(runtime.alternateScreenCommands).toBe(1)

  runtime.onPtyData('pty-1', '\x1b]133;D;0\x07', 2)
  expect(runtime.alternateScreenCommands).toBe(0)

  runtime.onPtyData('pty-1', '\x1b]133;C\x07', 3)
  expect(runtime.alternateScreenCommands).toBe(0)

  runtime.onPtyData('pty-1', '\x1b[?1049h', 4)
  expect(runtime.alternateScreenCommands).toBe(1)
  // A new command starts unflagged, with no D in between.
  runtime.onPtyData('pty-1', '\x1b]133;C\x07', 5)
  expect(runtime.alternateScreenCommands).toBe(0)

  runtime.onPtyData('pty-1', '\x1b[?1049h', 6)
  await runtime.onPtyExit('pty-1', 0)
  expect(runtime.alternateScreenCommands).toBe(0)
  expect(runtime.trackedCommandStarts).toBe(0)
})
