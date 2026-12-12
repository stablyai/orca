import { setMenuBarHostListener, type MenuBarHost } from '../tray/mac-menu-bar-host'
import type { Worker } from 'node:worker_threads'
import os from 'node:os'
import { spawnWorkerThread } from '../worker-threads/worker-thread-spawn'
import { app, powerMonitor } from 'electron'
import { hangDetectionMarkerPath } from './hang-detection-marker'
import { resolveHangWatchdogWorkerPath } from './hang-watchdog-worker-path'
import { getTraceFilePath, resolveObservabilityConsent } from '../observability'
import { nativeHangCaptureDirectory } from './native-hang-capture-store'
import { recordRecoveredMainThreadStall } from './recovered-stall-trace'
import {
  ensureMainBlockingCallSlot,
  retireMainBlockingCallSlot
} from '../diagnostics/main-blocking-call-slot'
import { annotateMainThreadSyncFs } from '../diagnostics/main-sync-fs-annotation'
import {
  HANG_WATCHDOG_CHECK_INTERVAL_MS,
  HANG_WATCHDOG_HEARTBEAT_INTERVAL_MS,
  HANG_WATCHDOG_STALL_MS,
  HANG_WATCHDOG_TIMEOUT_MS,
  type HangWatchdogWorkerData,
  type HangWatchdogToMainMessage,
  type MainToHangWatchdogWorkerMessage
} from './hang-watchdog-worker-protocol'

export type MainThreadHangWatchdogHandle = {
  stop: () => void
  worker: Worker
  setMenuBarIconSetting: (enabled: boolean) => void
  setMenuBarHost: (host: MenuBarHost | null) => void
}

function positiveTiming(value: string | undefined, fallback: number): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback
}

export function installMainThreadHangWatchdog(options: {
  userDataPath: string
}): MainThreadHangWatchdogHandle | null {
  // The worker heartbeat watches any platform; native `sample` capture stays macOS-only in the worker.
  if (process.platform !== 'darwin' && process.platform !== 'win32') {
    return null
  }
  if (!resolveObservabilityConsent().localFileEnabled) {
    return null
  }
  // Debugger pauses are normal in development; enable only when packaged or explicitly forced.
  if (!app.isPackaged && process.env.ORCA_HANG_WATCHDOG_FORCE !== '1') {
    return null
  }
  const workerPath = resolveHangWatchdogWorkerPath(app.getAppPath(), app.isPackaged)
  const workerData: HangWatchdogWorkerData = {
    parentPid: process.pid,
    markerPath: hangDetectionMarkerPath(options.userDataPath),
    tracePath: getTraceFilePath(),
    artifactDirectory: nativeHangCaptureDirectory(options.userDataPath),
    processMetadata: {
      appVersion: app.getVersion(),
      electronVersion: process.versions.electron ?? 'unknown',
      chromeVersion: process.versions.chrome ?? 'unknown',
      arch: os.arch(),
      osRelease: os.release(),
      osVersion: os.version()
    },
    timeoutMs: positiveTiming(process.env.ORCA_HANG_WATCHDOG_TIMEOUT_MS, HANG_WATCHDOG_TIMEOUT_MS),
    stallMs: positiveTiming(process.env.ORCA_HANG_WATCHDOG_STALL_MS, HANG_WATCHDOG_STALL_MS),
    checkIntervalMs: positiveTiming(
      process.env.ORCA_HANG_WATCHDOG_CHECK_INTERVAL_MS,
      HANG_WATCHDOG_CHECK_INTERVAL_MS
    )
  }
  // Before the spawn: the worker inherits the slot, and sync fs calls start naming themselves in it.
  ensureMainBlockingCallSlot()
  annotateMainThreadSyncFs()
  let worker: Worker
  try {
    worker = spawnWorkerThread(workerPath, {
      name: 'orca-main-thread-hang-watchdog',
      workerData,
      resourceLimits: {
        maxYoungGenerationSizeMb: 2,
        maxOldGenerationSizeMb: 32,
        codeRangeSizeMb: 16
      }
    })
  } catch (error) {
    console.error('[hang-watchdog] failed to start watchdog worker:', error)
    retireMainBlockingCallSlot()
    return null
  }
  let stopped = false
  const postMessage = (message: MainToHangWatchdogWorkerMessage): void => {
    if (stopped && message.type !== 'shutdown') {
      return
    }
    try {
      worker.postMessage(message)
    } catch {
      // The worker already exited.
    }
  }
  worker.on('message', (message: HangWatchdogToMainMessage) => {
    if (
      message?.type === 'stall-recovered' &&
      Number.isFinite(message.unresponsiveMs) &&
      Number.isFinite(message.endedAt)
    ) {
      recordRecoveredMainThreadStall(message)
    }
  })
  const powerEvents: NodeJS.EventEmitter = powerMonitor
  const powerListeners = (['suspend', 'resume', 'lock-screen', 'unlock-screen'] as const).map(
    (event) => {
      const listener = (): void =>
        postMessage({ type: 'power-event', event, observedAt: Date.now() })
      powerEvents.on(event, listener)
      return { event, listener }
    }
  )
  const removePowerListeners = (): void => {
    for (const { event, listener } of powerListeners) {
      powerEvents.off(event, listener)
    }
  }
  const heartbeatTimer = setInterval(() => {
    postMessage({ type: 'heartbeat' })
  }, HANG_WATCHDOG_HEARTBEAT_INTERVAL_MS)
  heartbeatTimer.unref?.()
  const stop = (): void => {
    if (stopped) {
      return
    }
    stopped = true
    // Drop the app listener immediately so retired workers are not retained by its closure.
    app.off('will-quit', stop)
    removePowerListeners()
    clearInterval(heartbeatTimer)
    postMessage({ type: 'shutdown' })
  }
  worker.on('error', (error) => {
    console.error('[hang-watchdog] watchdog worker failed:', error)
    stop()
  })
  worker.once('exit', () => {
    stopped = true
    retireMainBlockingCallSlot()
    app.off('will-quit', stop)
    removePowerListeners()
    clearInterval(heartbeatTimer)
  })
  worker.unref()
  app.on('will-quit', stop)
  const setMenuBarHost = (host: MenuBarHost | null): void =>
    postMessage({ type: 'menu-bar-setting', state: { menuBarHost: host } })
  // Hang captures tag which process owns the menu-bar icon.
  setMenuBarHostListener(setMenuBarHost)
  return {
    stop,
    worker,
    setMenuBarIconSetting: (enabled) =>
      postMessage({ type: 'menu-bar-setting', state: { showMenuBarIcon: enabled } }),
    setMenuBarHost
  }
}
