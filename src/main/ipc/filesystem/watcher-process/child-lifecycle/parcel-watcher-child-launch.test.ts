import { EventEmitter } from 'node:events'
import type { ChildProcess } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { spawnMock, forkMock } = vi.hoisted(() => ({
  spawnMock: vi.fn(),
  forkMock: vi.fn()
}))

vi.mock('node:child_process', () => ({
  spawn: spawnMock,
  fork: forkMock
}))

vi.mock('./parcel-watcher-canary-directory', () => ({
  createWatcherCanaryDirectory: vi.fn(() => '/tmp/mock-canary'),
  removeWatcherCanaryDirectory: vi.fn()
}))

vi.mock('../../../../telemetry/rust-native-daemon-telemetry', () => ({
  trackRustNativeDaemonLaunch: vi.fn()
}))

import {
  launchWatcherChild,
  resetRustSidecarStateForTest,
  WATCHER_CANARY_STALL_RESTART_EXIT_CODE
} from './parcel-watcher-child-launch'
import { isRustSidecarDisabledAfterFailure } from './rust-sidecar-discovery'

class FakeChildProcess extends EventEmitter {
  pid = 4242
  stdin = new EventEmitter()
  stdout = Object.assign(new EventEmitter(), { resume: vi.fn() })
  stderr = new EventEmitter()
}

describe('launchWatcherChild Rust sidecar fallback latch', () => {
  const originalSidecarBin = process.env.ORCA_SIDECAR_BIN
  const originalUseRust = process.env.ORCA_USE_RUST_WATCHER

  beforeEach(() => {
    spawnMock.mockReset()
    forkMock.mockReset()
    resetRustSidecarStateForTest()
    process.env.ORCA_SIDECAR_BIN = '/fake/orca-sidecar'
    delete process.env.ORCA_USE_RUST_WATCHER
  })

  afterEach(() => {
    resetRustSidecarStateForTest()
    if (originalSidecarBin === undefined) {
      delete process.env.ORCA_SIDECAR_BIN
    } else {
      process.env.ORCA_SIDECAR_BIN = originalSidecarBin
    }
    if (originalUseRust === undefined) {
      delete process.env.ORCA_USE_RUST_WATCHER
    } else {
      process.env.ORCA_USE_RUST_WATCHER = originalUseRust
    }
  })

  it('does not latch Node fallback on planned canary stall restart exit code 2', () => {
    const firstChild = new FakeChildProcess()
    const secondChild = new FakeChildProcess()
    spawnMock.mockReturnValueOnce(firstChild).mockReturnValueOnce(secondChild)

    const onGone = vi.fn()
    const launched = launchWatcherChild('/fake/entry.js', '/tmp/canary', vi.fn(), onGone)
    expect(launched?.child).toBe(firstChild as unknown as ChildProcess)
    expect(spawnMock).toHaveBeenCalledTimes(1)

    firstChild.emit('exit', WATCHER_CANARY_STALL_RESTART_EXIT_CODE, null)
    firstChild.stdout.emit('end')

    expect(isRustSidecarDisabledAfterFailure()).toBe(false)
    expect(onGone).toHaveBeenCalledWith(firstChild, WATCHER_CANARY_STALL_RESTART_EXIT_CODE, null)

    const relaunched = launchWatcherChild('/fake/entry.js', '/tmp/canary', vi.fn(), vi.fn())
    expect(relaunched?.child).toBe(secondChild as unknown as ChildProcess)
    expect(spawnMock).toHaveBeenCalledTimes(2)
    expect(forkMock).not.toHaveBeenCalled()

    secondChild.emit('exit', 0, null)
    secondChild.stdout.emit('end')
  })

  it('latches Node fallback on unexpected non-zero exit codes', () => {
    const firstChild = new FakeChildProcess()
    const fallbackChild = new FakeChildProcess()
    spawnMock.mockReturnValueOnce(firstChild)
    forkMock.mockReturnValueOnce(fallbackChild)

    const onGone = vi.fn()
    launchWatcherChild('/fake/entry.js', '/tmp/canary', vi.fn(), onGone)

    firstChild.emit('exit', 1, null)
    firstChild.stdout.emit('end')

    expect(isRustSidecarDisabledAfterFailure()).toBe(true)
    expect(onGone).toHaveBeenCalledWith(firstChild, 1, null)

    const relaunched = launchWatcherChild('/fake/entry.js', '/tmp/canary', vi.fn(), vi.fn())
    expect(relaunched?.child).toBe(fallbackChild as unknown as ChildProcess)
    expect(spawnMock).toHaveBeenCalledTimes(1)
    expect(forkMock).toHaveBeenCalledTimes(1)

    fallbackChild.emit('exit', 0, null)
  })

  it('latches Node fallback on unexpected signal termination', () => {
    const firstChild = new FakeChildProcess()
    spawnMock.mockReturnValueOnce(firstChild)

    launchWatcherChild('/fake/entry.js', '/tmp/canary', vi.fn(), vi.fn())
    firstChild.emit('exit', null, 'SIGABRT')
    firstChild.stdout.emit('end')

    expect(isRustSidecarDisabledAfterFailure()).toBe(true)
  })
})
