import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  deferUntilWslDistroRunning,
  noteWslDistroMayHaveStopped,
  wasWslDistroWokenSince
} from '../../../wsl/discovery/wsl-background-distro-gate'
import { noteLocalWslTerminalSpawn } from './spawn-wsl-distro-notes'

// The gate's notes are module-wide: each test uses its own distro.
let distroId = 0
let distro = ''

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'performance'] })
  distro = `Attach${++distroId}`
})

afterEach(() => {
  vi.useRealTimers()
})

function spawnInto(reattach: boolean): { woken: boolean; released: boolean } {
  noteWslDistroMayHaveStopped(distro)
  const since = performance.now()
  const deferred = vi.fn()
  deferUntilWslDistroRunning(distro, 'test-work', deferred)
  vi.advanceTimersByTime(100)
  noteLocalWslTerminalSpawn({
    ptyId: `pty-${distro}`,
    wslDistro: distro,
    reattach,
    spawnStartedAt: performance.now(),
    connectionId: undefined,
    shellOverride: undefined,
    cwd: undefined
  })
  return { woken: wasWslDistroWokenSince(distro, since), released: deferred.mock.calls.length > 0 }
}

it('lifts no stop window and releases no held work for a reattach to a live session', () => {
  expect(spawnInto(true)).toEqual({ woken: false, released: false })
})

it('wakes the distro and releases held work for a new WSL terminal', () => {
  expect(spawnInto(false)).toEqual({ woken: true, released: true })
})
