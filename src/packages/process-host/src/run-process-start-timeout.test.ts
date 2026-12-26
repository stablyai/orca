import { ChildProcess } from 'node:child_process'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { runProcess } from './run-process'

class PendingProcess extends ChildProcess {
  override stdin = new PassThrough()
  override stdout = new PassThrough()
  override stderr = new PassThrough()
  override kill = vi.fn(() => true)
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

// `ssh -G` depends on this: a slow start taken for a timeout drops the user and key from ssh_config.
it('counts timeoutMs from the start of a launched child that has its own start limit', async () => {
  const child = new PendingProcess()
  const withdrawPendingLaunch = vi.fn()
  const pending = runProcess({
    program: 'ssh.exe',
    timeoutMs: 5_000,
    startTimeoutMs: 60_000,
    launch: () => ({ child, withdrawPendingLaunch })
  })

  await vi.advanceTimersByTimeAsync(40_000)
  expect(withdrawPendingLaunch).not.toHaveBeenCalled()

  child.emit('spawn')
  await vi.advanceTimersByTimeAsync(4_999)
  expect(child.kill).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  expect(child.kill).toHaveBeenCalled()

  child.emit('close', null, 'SIGTERM')
  await expect(pending).resolves.toMatchObject({ timedOut: true })
})
