import { EventEmitter } from 'node:events'
import type { BrowserWindow } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MainWindowLaunchFailedReason } from '../../../shared/telemetry/schemas/telemetry-app-event-schemas'

const { trackMock, powerGenerationMock, isStoppingMock, onHostShutdownMock } = vi.hoisted(() => ({
  trackMock: vi.fn(),
  powerGenerationMock: vi.fn(() => 0),
  isStoppingMock: vi.fn(() => false),
  onHostShutdownMock: vi.fn(() => () => {})
}))

vi.mock('../../telemetry/client', () => ({ track: trackMock }))
vi.mock('../../power/system-power-lifecycle', () => ({
  systemPowerGeneration: powerGenerationMock
}))
vi.mock('../quit/host-shutdown-state', () => ({
  isHostStoppingOrShuttingDown: isStoppingMock,
  onHostShutdown: onHostShutdownMock
}))

import {
  MAIN_WINDOW_LAUNCH_LATE_GRACE_MS,
  MAIN_WINDOW_LAUNCH_TIMEOUT_MS,
  watchMainWindowLaunch
} from './main-window-launch-watch'

function createFakeWindow() {
  const winEmitter = new EventEmitter()
  const wcEmitter = new EventEmitter()
  const ipcEmitter = new EventEmitter()
  let destroyed = false

  const webContents = Object.assign(wcEmitter, {
    ipc: ipcEmitter,
    isDestroyed: () => destroyed
  })
  const window = Object.assign(winEmitter, {
    webContents,
    isDestroyed: () => destroyed
  })

  return {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub implements the BrowserWindow/WebContents EventEmitter surface watchMainWindowLaunch reads.
    window: window as unknown as BrowserWindow,
    winEmitter,
    wcEmitter,
    ipcEmitter,
    destroy: () => {
      destroyed = true
      winEmitter.emit('closed')
      wcEmitter.emit('destroyed')
    }
  }
}

function reportedReasons(): MainWindowLaunchFailedReason[] {
  return trackMock.mock.calls.map(([, props]) => props.reason)
}

describe('watchMainWindowLaunch', () => {
  beforeEach(() => {
    trackMock.mockReset()
    powerGenerationMock.mockReset().mockReturnValue(0)
    isStoppingMock.mockReset().mockReturnValue(false)
    onHostShutdownMock.mockReset().mockImplementation(() => () => {})
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it('reports the highest-priority failure reason and clears reasons on recovery navigation', () => {
    vi.useFakeTimers()

    const cases: {
      name: string
      drive: (fake: ReturnType<typeof createFakeWindow>) => void
      expected: MainWindowLaunchFailedReason | null
    }[] = [
      {
        name: 'page_never_loaded when nothing finishes',
        drive: () => {},
        expected: 'page_never_loaded'
      },
      {
        name: 'app_not_started when page loads without mount mark',
        drive: ({ wcEmitter }) => {
          wcEmitter.emit('did-finish-load')
        },
        expected: 'app_not_started'
      },
      {
        name: 'not_painted when mount mark arrives without ready-to-show',
        drive: ({ wcEmitter, ipcEmitter }) => {
          wcEmitter.emit('did-finish-load')
          ipcEmitter.emit('crashReports:recordBreadcrumb', {}, { name: 'renderer_app_mounted' })
        },
        expected: 'not_painted'
      },
      {
        name: 'load_failed for main-frame non-aborted errors, ignoring subframe and ERR_ABORTED',
        drive: ({ wcEmitter }) => {
          wcEmitter.emit('did-fail-load', {}, -105, 'ERR_NAME_NOT_RESOLVED', 'file://a', false)
          wcEmitter.emit('did-fail-load', {}, -3, 'ERR_ABORTED', 'file://a', true)
          wcEmitter.emit('did-fail-load', {}, -6, 'ERR_FILE_NOT_FOUND', 'file://a', true)
        },
        expected: 'load_failed'
      },
      {
        name: 'renderer_gone outranks load_failed',
        drive: ({ wcEmitter }) => {
          wcEmitter.emit('did-fail-load', {}, -6, 'ERR_FILE_NOT_FOUND', 'file://a', true)
          wcEmitter.emit('render-process-gone', {}, { reason: 'crashed' })
        },
        expected: 'renderer_gone'
      },
      {
        name: 'new main-frame navigation clears earlier crash/load_failed and succeeds once mounted and painted',
        drive: ({ winEmitter, wcEmitter, ipcEmitter }) => {
          wcEmitter.emit('render-process-gone', {}, { reason: 'crashed' })
          wcEmitter.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
          wcEmitter.emit('did-finish-load')
          ipcEmitter.emit('crashReports:recordBreadcrumb', {}, { name: 'renderer_app_mounted' })
          winEmitter.emit('ready-to-show')
        },
        expected: null
      },
      {
        name: 'new main-frame navigation clears earlier renderer_gone when reload stalls',
        drive: ({ wcEmitter }) => {
          wcEmitter.emit('render-process-gone', {}, { reason: 'crashed' })
          wcEmitter.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
        },
        expected: 'page_never_loaded'
      },
      {
        name: 'closed window sends nothing',
        drive: (fake) => {
          vi.advanceTimersByTime(5_000)
          fake.destroy()
        },
        expected: null
      }
    ]

    for (const testCase of cases) {
      trackMock.mockClear()
      const fake = createFakeWindow()
      watchMainWindowLaunch(fake.window, { isQuitting: () => false })
      testCase.drive(fake)
      vi.advanceTimersByTime(MAIN_WINDOW_LAUNCH_TIMEOUT_MS)
      expect(reportedReasons(), testCase.name).toEqual(testCase.expected ? [testCase.expected] : [])
      if (!fake.window.isDestroyed()) {
        expect(fake.ipcEmitter.listenerCount('crashReports:recordBreadcrumb'), testCase.name).toBe(
          0
        )
      }
    }
  })

  it('re-arms once for sleep (ending quietly on a second sleep) and once for a late timer, and stays silent on quit', () => {
    vi.useFakeTimers()

    let currentNow = 0
    vi.spyOn(performance, 'now').mockImplementation(() => currentNow)

    // Sleep re-arms once; a second sleep ends quietly without reporting.
    let powerGen = 1
    powerGenerationMock.mockImplementation(() => powerGen)
    const sleepFake = createFakeWindow()
    watchMainWindowLaunch(sleepFake.window, { isQuitting: () => false })
    powerGen = 2
    currentNow = MAIN_WINDOW_LAUNCH_TIMEOUT_MS
    vi.advanceTimersByTime(MAIN_WINDOW_LAUNCH_TIMEOUT_MS)
    expect(reportedReasons()).toEqual([])
    powerGen = 3
    currentNow += MAIN_WINDOW_LAUNCH_TIMEOUT_MS + MAIN_WINDOW_LAUNCH_LATE_GRACE_MS + 1
    vi.advanceTimersByTime(MAIN_WINDOW_LAUNCH_TIMEOUT_MS)
    expect(reportedReasons()).toEqual([])
    expect(sleepFake.ipcEmitter.listenerCount('crashReports:recordBreadcrumb')).toBe(0)

    // Late timer re-arms once, not a second time even if the next timer is also late.
    trackMock.mockClear()
    powerGen = 0
    currentNow = 0
    const lateFake = createFakeWindow()
    watchMainWindowLaunch(lateFake.window, { isQuitting: () => false })
    currentNow = MAIN_WINDOW_LAUNCH_TIMEOUT_MS + MAIN_WINDOW_LAUNCH_LATE_GRACE_MS + 1
    vi.advanceTimersByTime(MAIN_WINDOW_LAUNCH_TIMEOUT_MS)
    expect(reportedReasons()).toEqual([])
    currentNow += MAIN_WINDOW_LAUNCH_TIMEOUT_MS + MAIN_WINDOW_LAUNCH_LATE_GRACE_MS + 1
    vi.advanceTimersByTime(MAIN_WINDOW_LAUNCH_TIMEOUT_MS)
    expect(reportedReasons()).toEqual(['page_never_loaded'])

    // Success during the late-timer extension sends nothing.
    trackMock.mockClear()
    currentNow = 0
    const recoveredFake = createFakeWindow()
    watchMainWindowLaunch(recoveredFake.window, { isQuitting: () => false })
    currentNow = MAIN_WINDOW_LAUNCH_TIMEOUT_MS + MAIN_WINDOW_LAUNCH_LATE_GRACE_MS + 1
    vi.advanceTimersByTime(MAIN_WINDOW_LAUNCH_TIMEOUT_MS)
    expect(reportedReasons()).toEqual([])
    recoveredFake.wcEmitter.emit('did-finish-load')
    recoveredFake.ipcEmitter.emit(
      'crashReports:recordBreadcrumb',
      {},
      { name: 'renderer_app_mounted' }
    )
    recoveredFake.winEmitter.emit('ready-to-show')
    currentNow += MAIN_WINDOW_LAUNCH_TIMEOUT_MS
    vi.advanceTimersByTime(MAIN_WINDOW_LAUNCH_TIMEOUT_MS)
    expect(reportedReasons()).toEqual([])

    // Quitting before timeout sends nothing.
    trackMock.mockClear()
    let quitting = false
    const quitFake = createFakeWindow()
    watchMainWindowLaunch(quitFake.window, { isQuitting: () => quitting })
    quitting = true
    vi.advanceTimersByTime(MAIN_WINDOW_LAUNCH_TIMEOUT_MS)
    expect(reportedReasons()).toEqual([])
  })
})
