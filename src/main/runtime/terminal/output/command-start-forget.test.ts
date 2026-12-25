import { expect, it } from 'vitest'
import { OrcaRuntimeService } from '../../orca-runtime'

class CommandStartRuntime extends OrcaRuntimeService {
  get trackedCommandStarts(): number {
    return this.shellCommandMarks['startedAt'].size
  }
}

it('forgets when a PTY’s command started once the PTY exits', async () => {
  const runtime = new CommandStartRuntime()
  runtime.onPtyData('pty-1', '\x1b]133;C\x07', 1)
  expect(runtime.trackedCommandStarts).toBe(1)

  await runtime.onPtyExit('pty-1', 0)
  expect(runtime.trackedCommandStarts).toBe(0)
})
