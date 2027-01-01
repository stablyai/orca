import { PassThrough } from 'node:stream'
import { vi } from 'vitest'
import { execCommand } from './remote-exec-command'

/** A real `execCommand` timeout whose time limit fired `lateMs` late; an hour is a computer that slept. */
export async function execTimeout(lateMs: number): Promise<unknown> {
  const channel = Object.assign(new PassThrough(), {
    stdin: new PassThrough(),
    stderr: new PassThrough(),
    close: () => void channel.emit('close', null)
  })
  const start = performance.now()
  const clock = vi.spyOn(performance, 'now').mockReturnValueOnce(start)
  clock.mockReturnValue(start + lateMs)
  try {
    return await execCommand(
      { exec: async () => channel, usesSystemSshTransport: () => false },
      'uname',
      { timeoutMs: 1 }
    ).catch((error: unknown) => error)
  } finally {
    clock.mockRestore()
  }
}
