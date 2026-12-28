import { expect, it } from 'vitest'
import { runProcess } from './run-process'

it.skipIf(process.platform === 'win32')(
  'settles on exit while a background descendant still holds the output',
  async () => {
    const result = await runProcess({
      program: '/bin/sh',
      args: ['-c', 'sleep 20 & echo $!; exit 7'],
      settleOnExit: true,
      terminationBarrier: true,
      timeoutMs: 5_000
    })
    const descendant = Number(result.stdout)

    expect(result).toMatchObject({ code: 7, timedOut: false })
    // Still running: a finished command's daemon is not the caller's to end.
    expect(process.kill(descendant, 'SIGTERM')).toBe(true)
  }
)
