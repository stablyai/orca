import { ChildProcess } from 'node:child_process'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runProcess } from './run-process'
import { _setWindowsTaskkillLauncherForTests } from './windows-tree-kill'

class FakeProcess extends ChildProcess {
  override pid = 4242
  override exitCode: number | null = null
  override signalCode: NodeJS.Signals | null = null
  override stdin = new PassThrough()
  override stdout = new PassThrough()
  override stderr = new PassThrough()
  override kill = vi.fn((_signal?: NodeJS.Signals | number) => {
    this.exitCode = 1
    this.emit('exit', 1, null)
    this.emit('close', 1, null)
    return true
  })
}

describe('Windows termination barrier proof in runProcess', () => {
  const originalPlatform = process.platform
  const launchedTaskkills: FakeProcess[] = []

  beforeEach(() => {
    vi.useFakeTimers()
    launchedTaskkills.length = 0
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
    _setWindowsTaskkillLauncherForTests(() => {
      const taskkill = new FakeProcess()
      launchedTaskkills.push(taskkill)
      return taskkill
    })
  })

  afterEach(() => {
    _setWindowsTaskkillLauncherForTests(null)
    Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true })
    vi.useRealTimers()
  })

  it('releases child lifetime on root close but withholds tree proof when Windows taskkill is unverifiable', async () => {
    const child = new FakeProcess()
    const abort = new AbortController()
    const onChildTerminated = vi.fn()
    const onTreeTerminationVerified = vi.fn()

    const pending = runProcess({
      program: 'git.exe',
      args: ['clone'],
      timeoutMs: null,
      signal: abort.signal,
      terminationBarrier: 'wait-for-posix-group',
      onChildTerminated,
      onTreeTerminationVerified,
      launch: () => ({
        child,
        withdrawPendingLaunch: () => {}
      })
    })

    abort.abort()
    expect(launchedTaskkills).toHaveLength(1)
    // taskkill fails (e.g. exit 128), triggering killRoot() which closes the root child.
    launchedTaskkills[0].emit('close', 128)

    await vi.advanceTimersByTimeAsync(15_000)
    await pending

    // Lifetime still releases so Git admission permits and mutation fences never leak.
    expect(onChildTerminated).toHaveBeenCalledTimes(1)
    // Tree proof stays withheld so clone cancellation fails closed instead of deleting under live descendants.
    expect(onTreeTerminationVerified).not.toHaveBeenCalled()
  })

  it('reports both lifetime and tree proof when Windows taskkill proves the tree exited', async () => {
    const child = new FakeProcess()
    const abort = new AbortController()
    const onChildTerminated = vi.fn()
    const onTreeTerminationVerified = vi.fn()

    const pending = runProcess({
      program: 'git.exe',
      args: ['clone'],
      timeoutMs: null,
      signal: abort.signal,
      terminationBarrier: 'wait-for-posix-group',
      onChildTerminated,
      onTreeTerminationVerified,
      launch: () => ({
        child,
        withdrawPendingLaunch: () => {}
      })
    })

    abort.abort()
    expect(launchedTaskkills).toHaveLength(1)
    launchedTaskkills[0].emit('close', 0)

    await vi.advanceTimersByTimeAsync(0)
    await pending

    expect(onChildTerminated).toHaveBeenCalledTimes(1)
    expect(onTreeTerminationVerified).toHaveBeenCalledTimes(1)
  })
})
