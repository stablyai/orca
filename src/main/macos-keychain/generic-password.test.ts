import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { execFile } from 'node:child_process'
import { execSecurityCommand } from './generic-password'

vi.mock('node:child_process', () => ({ execFile: vi.fn() }))

const mockExecFile = vi.mocked(execFile)

type FakeChild = {
  kill: ReturnType<typeof vi.fn>
  stdout: EventEmitter
  stderr: EventEmitter
}

let exitCallback: ((error: Error | null, stdout: string, stderr: string) => void) | undefined
let child: FakeChild

function finishOk(stdout = ''): void {
  if (stdout) {
    child.stdout.emit('data', Buffer.from(stdout))
  }
  exitCallback?.(null, stdout, '')
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  exitCallback = undefined
  child = {
    kill: vi.fn(),
    stdout: new EventEmitter(),
    stderr: new EventEmitter()
  }
  mockExecFile.mockImplementation(((
    _program: string,
    _args: readonly string[],
    _options: object,
    callback: typeof exitCallback
  ) => {
    exitCallback = callback
    return child as never
  }) as never)
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  mockExecFile.mockReset()
})

it('a stalled loop must not kill a read the child already finished', async () => {
  const promise = execSecurityCommand(['find-generic-password', '-s', 'svc', '-a', 'me', '-w'])
  // Expiry fires while the loop is stalled; the child's exit callback is already queued.
  vi.advanceTimersByTime(3_000)
  expect(child.kill).not.toHaveBeenCalled()
  finishOk('credentials-json')
  // The queued completion must win before the timeout's yielded turn runs.
  await expect(promise).resolves.toEqual({ stdout: 'credentials-json', stderr: '' })
  expect(child.kill).not.toHaveBeenCalled()
})

it('resolves with streamed output even when the completion callback reports empty buffers', async () => {
  const promise = execSecurityCommand(['find-generic-password', '-s', 'svc', '-a', 'me', '-w'])
  child.stdout.emit('data', Buffer.from('streamed-json'))
  // execFile can hand back empty buffers for an already-exited child after a stall.
  exitCallback?.(null, '', '')
  await expect(promise).resolves.toEqual({ stdout: 'streamed-json', stderr: '' })
})

it('a genuinely hung security still times out and is killed', async () => {
  const promise = execSecurityCommand(['find-generic-password', '-s', 'svc', '-a', 'me', '-w'])
  vi.advanceTimersByTime(3_000)
  await expect(promise).rejects.toMatchObject({ code: 'ETIMEDOUT' })
  expect(child.kill).toHaveBeenCalled()
})

it('a read that finishes before expiry defuses the timer', async () => {
  const promise = execSecurityCommand(['find-generic-password', '-s', 'svc', '-a', 'me', '-w'])
  finishOk('early-json')
  await expect(promise).resolves.toEqual({ stdout: 'early-json', stderr: '' })
  vi.advanceTimersByTime(60_000)
  expect(child.kill).not.toHaveBeenCalled()
})
