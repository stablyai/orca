import type { BrowserWindow } from 'electron'
import { RateLimitServicePolling } from './service-polling'
import { normalizePollingInterval } from './service-types'

export abstract class RateLimitServicePollTimer extends RateLimitServicePolling {
  setPollingInterval(ms: number): void {
    this.pollInterval = normalizePollingInterval(ms)
    if (this.timer) {
      this.stopTimer()
      this.startTimer()
    }
  }

  /** Arms the poll interval while someone watches and disarms it otherwise. */
  protected syncPollTimer(): void {
    // Why: an interval armed while the gate is closed only wakes the main process to return.
    if (!this.pollingStarted || !this.shouldBackgroundPoll()) {
      this.stopTimer()
      return
    }
    if (!this.timer) {
      this.startTimer()
    }
  }

  protected startTimer(): void {
    this.stopTimer()
    this.timer = setInterval(() => {
      // Cheap guard for a gate change that has not reached syncPollTimer yet.
      if (!this.shouldBackgroundPoll()) {
        return
      }
      void this.fetchAll()
    }, this.pollInterval)
  }

  protected stopTimer(): void {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
  }

  attach(mainWindow: BrowserWindow): void {
    this.detachWindowListeners?.()
    this.mainWindow = mainWindow
    const refreshOnResume = (): void => {
      this.syncPollTimer()
      this.flushDesktopUsage()
      void this.refreshIfWatched()
    }
    const pauseOnLeave = (): void => this.syncPollTimer()
    // Replacing windows must also detach the old closed listener.
    const detachWindowListeners = (): void => {
      mainWindow.removeListener('focus', refreshOnResume)
      mainWindow.removeListener('show', refreshOnResume)
      mainWindow.removeListener('restore', refreshOnResume)
      mainWindow.removeListener('blur', pauseOnLeave)
      mainWindow.removeListener('hide', pauseOnLeave)
      mainWindow.removeListener('minimize', pauseOnLeave)
      mainWindow.removeListener('closed', onClosed)
    }
    const onClosed = (): void => {
      detachWindowListeners()
      if (this.detachWindowListeners === detachWindowListeners) {
        this.detachWindowListeners = null
      }
      if (this.mainWindow === mainWindow) {
        this.mainWindow = null
        this.usagePublication.clearDesktop()
        this.syncPollTimer()
      }
    }
    mainWindow.on('focus', refreshOnResume)
    mainWindow.on('show', refreshOnResume)
    mainWindow.on('restore', refreshOnResume)
    mainWindow.on('blur', pauseOnLeave)
    mainWindow.on('hide', pauseOnLeave)
    mainWindow.on('minimize', pauseOnLeave)
    mainWindow.on('closed', onClosed)
    this.detachWindowListeners = detachWindowListeners
    this.syncPollTimer()
    // Quota probes spawn CLIs/use network; defer past first paint, then show/focus refresh.
    this.scheduleDeferredStartupRefresh()
  }
}
