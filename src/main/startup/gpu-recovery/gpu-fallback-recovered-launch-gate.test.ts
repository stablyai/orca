import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { BrowserWindow } from 'electron'
import { trackMainWindowShown } from '../../window/visibility/main-window-visibility'
import { mainProcessState } from '../main-process-state'
import {
  isWindowReadyForRecoveredPrompt,
  watchGpuFallbackRecoveredLaunchPrompt
} from './gpu-fallback-recovered-launch-gate'

class FakeWebContents extends EventEmitter {
  crashed = false
  destroyed = false
  isCrashed = () => this.crashed
  isDestroyed = () => this.destroyed
}

class FakeWindow extends EventEmitter {
  visible = false
  minimized = false
  destroyed = false
  webContents = new FakeWebContents()
  window: BrowserWindow

  constructor() {
    super()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fake implements the BrowserWindow surface read by the prompt gate
    this.window = this as unknown as BrowserWindow
  }

  isDestroyed = () => this.destroyed
  isVisible = () => this.visible
  isMinimized = () => this.minimized

  show(): void {
    this.visible = true
    this.emit('show')
  }

  hide(): void {
    this.visible = false
    this.emit('hide')
  }
}

describe('watchGpuFallbackRecoveredLaunchPrompt', () => {
  beforeEach(() => {
    mainProcessState.isQuitting = false
    mainProcessState.activeGpuFallbackMarker = {
      schemeVersion: 3,
      engagedAt: 1000,
      crashesInWindow: 3,
      userConfirmed: false,
      appVersion: '1.4.214',
      electronVersion: '',
      platform: 'win32'
    }
  })

  afterEach(() => {
    mainProcessState.activeGpuFallbackMarker = null
    mainProcessState.isQuitting = false
  })

  it('waits until both a real show and a clean main-frame load, ignoring error pages and repeats', () => {
    const fake = new FakeWindow()
    let readyCount = 0
    trackMainWindowShown(fake.window)
    watchGpuFallbackRecoveredLaunchPrompt(fake.window, () => {
      readyCount += 1
    })

    // 10s fallback reveals window before renderer finishes loading.
    fake.show()
    expect(readyCount).toBe(0)

    // Error page finishes loading after did-fail-load: must stay suppressed.
    fake.webContents.emit('did-fail-load', {}, -2, 'ERR_FAILED', 'file:///index.html', true)
    fake.webContents.emit('did-finish-load')
    expect(readyCount).toBe(0)

    // Retry navigation succeeds cleanly while visible: triggers once and detaches.
    fake.webContents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
    fake.webContents.emit('did-finish-load')
    expect(readyCount).toBe(1)

    fake.show()
    fake.webContents.emit('did-finish-load')
    expect(readyCount).toBe(1)
  })

  it('requires a live, shown, unhidden window in either event ordering', () => {
    const loadFirst = new FakeWindow()
    let loadFirstCount = 0
    trackMainWindowShown(loadFirst.window)
    watchGpuFallbackRecoveredLaunchPrompt(loadFirst.window, () => {
      loadFirstCount += 1
    })
    // Simulate Windows reporting isVisible() === true before show fires.
    loadFirst.visible = true
    loadFirst.webContents.emit('did-finish-load')
    expect(loadFirstCount).toBe(0)
    expect(isWindowReadyForRecoveredPrompt(loadFirst.window)).toBe(false)

    loadFirst.show()
    expect(loadFirstCount).toBe(1)

    // Crash after load (before show) blocks the prompt.
    const crashed = new FakeWindow()
    let crashedCount = 0
    trackMainWindowShown(crashed.window)
    watchGpuFallbackRecoveredLaunchPrompt(crashed.window, () => {
      crashedCount += 1
    })
    crashed.webContents.emit('did-finish-load')
    crashed.webContents.crashed = true
    crashed.webContents.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 5 })
    crashed.show()
    expect(crashedCount).toBe(0)

    // Hiding before load settles defers until shown again.
    const hidden = new FakeWindow()
    let hiddenCount = 0
    trackMainWindowShown(hidden.window)
    watchGpuFallbackRecoveredLaunchPrompt(hidden.window, () => {
      hiddenCount += 1
    })
    hidden.show()
    hidden.hide()
    hidden.webContents.emit('did-finish-load')
    expect(hiddenCount).toBe(0)
    hidden.show()
    expect(hiddenCount).toBe(1)
  })
})
