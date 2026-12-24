import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'

const win = { visible: true, isDestroyed: () => false, isVisible: () => win.visible }
vi.mock('electron', () => ({
  app: {},
  BaseWindow: {},
  BrowserWindow: { getAllWindows: () => [win] }
}))

import '../../../window/app-window-routing'
import { setFullWindowVisibilityChecker } from '../../../host/full-window-broadcast-port'
import { startCrashFuseResync } from './filesystem-watcher-crash-fuse-resync'
import { notifyMainWindowBecameVisible } from '../../../window/visibility/main-window-visibility'

// Guards #52678: crash-fuse cooldown resyncs must not keep a timer running while the window is hidden.
// Why every input: a windowless launch keeps resyncing, and an inherited E2E variable would make every launch windowless.
function stubLaunch(background: boolean): void {
  vi.stubEnv('ORCA_BACKGROUND_LAUNCH', background ? '1' : '')
  vi.stubEnv('ORCA_ORCAD_SIDECAR', '')
  vi.stubEnv('ORCA_E2E_HEADLESS', '')
  vi.stubEnv('ORCA_E2E_HEADFUL', '')
}

describe('crash-fuse cooldown resync while hidden', () => {
  afterAll(() => {
    setFullWindowVisibilityChecker(null)
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
    win.visible = true
  })

  it('parks while hidden and resumes with one resync on show', () => {
    vi.useFakeTimers()
    stubLaunch(false)
    let resyncs = 0
    const stop = startCrashFuseResync('/repo', () => resyncs++)
    vi.advanceTimersByTime(30_000)
    expect(resyncs).toBe(3)

    win.visible = false
    vi.advanceTimersByTime(10_000)
    resyncs = 0
    vi.advanceTimersByTime(120_000)
    expect(resyncs).toBe(0)
    expect(vi.getTimerCount()).toBe(0)

    win.visible = true
    notifyMainWindowBecameVisible()
    expect(resyncs).toBe(1)
    vi.advanceTimersByTime(20_000)
    expect(resyncs).toBe(3)
    stop()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('drops the show listener when the last root stops while parked', () => {
    vi.useFakeTimers()
    stubLaunch(false)
    win.visible = false
    let resyncs = 0
    const stop = startCrashFuseResync('/repo', () => resyncs++)
    vi.advanceTimersByTime(10_000)
    stop()
    win.visible = true
    notifyMainWindowBecameVisible()
    vi.advanceTimersByTime(30_000)
    expect(resyncs).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('keeps resyncing a windowless launch, which never shows', () => {
    vi.useFakeTimers()
    stubLaunch(true)
    win.visible = false
    let resyncs = 0
    const stop = startCrashFuseResync('/repo', () => resyncs++)
    vi.advanceTimersByTime(30_000)
    expect(resyncs).toBe(3)
    stop()
  })
})
