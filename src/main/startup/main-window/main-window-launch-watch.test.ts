import { EventEmitter } from 'node:events'
import type { BrowserWindow } from 'electron'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MainWindowLaunchFailedReason } from '../../../shared/telemetry/schemas/telemetry-app-event-schemas'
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

describe('watchMainWindowLaunch', () => {
  afterEach(() => {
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
      const fake = createFakeWindow()
      const reported: MainWindowLaunchFailedReason[] = []
      watchMainWindowLaunch(fake.window, {
        isQuitting: () => false,
        getPowerGeneration: () => 0,
        onShutdown: () => () => {},
        reportFailure: (reason) => reported.push(reason)
      })
      testCase.drive(fake)
      vi.advanceTimersByTime(MAIN_WINDOW_LAUNCH_TIMEOUT_MS)
      expect(reported, testCase.name).toEqual(testCase.expected ? [testCase.expected] : [])
      if (!fake.window.isDestroyed()) {
        expect(fake.ipcEmitter.listenerCount('crashReports:recordBreadcrumb'), testCase.name).toBe(
          0
        )
      }
    }
  })

  it('re-arms once when power generation changes or the timer fires more than 5 s late, and stays silent on quit', () => {
    vi.useFakeTimers()

    // Sleep (power generation changes) gives another full 20 s window.
    let powerGen = 1
    let currentNow = 0
    const sleepFake = createFakeWindow()
    const sleepReported: MainWindowLaunchFailedReason[] = []
    watchMainWindowLaunch(sleepFake.window, {
      isQuitting: () => false,
      now: () => currentNow,
      getPowerGeneration: () => powerGen,
      onShutdown: () => () => {},
      reportFailure: (reason) => sleepReported.push(reason)
    })
    powerGen = 2
    currentNow = MAIN_WINDOW_LAUNCH_TIMEOUT_MS
    vi.advanceTimersByTime(MAIN_WINDOW_LAUNCH_TIMEOUT_MS)
    expect(sleepReported).toEqual([])
    currentNow += MAIN_WINDOW_LAUNCH_TIMEOUT_MS
    vi.advanceTimersByTime(MAIN_WINDOW_LAUNCH_TIMEOUT_MS)
    expect(sleepReported).toEqual(['page_never_loaded'])

    // Timer firing > 5 s late gives another 20 s window, where success sends nothing.
    currentNow = 0
    const lateFake = createFakeWindow()
    const lateReported: MainWindowLaunchFailedReason[] = []
    watchMainWindowLaunch(lateFake.window, {
      isQuitting: () => false,
      now: () => currentNow,
      getPowerGeneration: () => 0,
      onShutdown: () => () => {},
      reportFailure: (reason) => lateReported.push(reason)
    })
    currentNow = MAIN_WINDOW_LAUNCH_TIMEOUT_MS + MAIN_WINDOW_LAUNCH_LATE_GRACE_MS + 1
    vi.advanceTimersByTime(MAIN_WINDOW_LAUNCH_TIMEOUT_MS)
    expect(lateReported).toEqual([])
    lateFake.wcEmitter.emit('did-finish-load')
    lateFake.ipcEmitter.emit('crashReports:recordBreadcrumb', {}, { name: 'renderer_app_mounted' })
    lateFake.winEmitter.emit('ready-to-show')
    currentNow += MAIN_WINDOW_LAUNCH_TIMEOUT_MS
    vi.advanceTimersByTime(MAIN_WINDOW_LAUNCH_TIMEOUT_MS)
    expect(lateReported).toEqual([])

    // Quitting before timeout sends nothing.
    let quitting = false
    const quitFake = createFakeWindow()
    const quitReported: MainWindowLaunchFailedReason[] = []
    watchMainWindowLaunch(quitFake.window, {
      isQuitting: () => quitting,
      getPowerGeneration: () => 0,
      onShutdown: () => () => {},
      reportFailure: (reason) => quitReported.push(reason)
    })
    quitting = true
    vi.advanceTimersByTime(MAIN_WINDOW_LAUNCH_TIMEOUT_MS)
    expect(quitReported).toEqual([])
  })
})
