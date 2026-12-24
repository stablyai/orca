import { app, BrowserWindow, powerMonitor } from 'electron'
import { recordCrashBreadcrumb } from '../crash-reporting/breadcrumbs/crash-breadcrumb-store'
import {
  getSystemPowerState,
  onSystemResume,
  publishSystemResume,
  publishSystemSuspend
} from './system-power-lifecycle'

export const SYSTEM_RESUMED_CHANNEL = 'system:resumed'

type ResumeEventSource = Pick<NodeJS.EventEmitter, 'on' | 'off'>

function readNumericLimit(value: unknown): number | undefined {
  if (value === null || typeof value !== 'object' || !('limit' in value)) {
    return undefined
  }
  const limit = Number(value.limit)
  return Number.isFinite(limit) ? limit : undefined
}

function readThermalState(value: unknown): string | undefined {
  if (value === null || typeof value !== 'object' || !('state' in value)) {
    return undefined
  }
  return value.state === undefined ? undefined : String(value.state)
}

type ResumeBroadcastWindow = {
  isDestroyed(): boolean
  webContents: { send(channel: string): void }
}

type SystemResumeBroadcastOptions = {
  resumeSource?: ResumeEventSource
  activitySource?: ResumeEventSource
  getWindows?: () => ResumeBroadcastWindow[]
  now?: () => number
  platform?: NodeJS.Platform
}

// Short sleeps cannot explain a multi-minute heartbeat gap; save breadcrumb slots.
const MIN_REPORTABLE_SUSPEND_MS = 60_000

// Renderers cannot observe OS wake directly, including through visibilitychange on Linux.
export function registerSystemResumeBroadcast(
  options: SystemResumeBroadcastOptions = {}
): () => void {
  const resumeSource: ResumeEventSource = options.resumeSource ?? powerMonitor
  const activitySource: ResumeEventSource | undefined =
    options.activitySource ?? (app && typeof app.on === 'function' ? app : undefined)
  const getWindows = options.getWindows ?? (() => BrowserWindow.getAllWindows())
  const now = options.now ?? Date.now
  const platform = options.platform ?? process.platform
  let suspendedAt: number | null = null

  const onSuspend = (): void => {
    // Dark wake can re-suspend without resume; retain the earliest stamp to explain the full gap.
    suspendedAt ??= now()
    publishSystemSuspend()
  }

  const onResume = (): void => {
    const suspendedForMs = suspendedAt === null ? null : Math.max(0, now() - suspendedAt)
    if (suspendedForMs !== null && suspendedForMs >= MIN_REPORTABLE_SUSPEND_MS) {
      recordCrashBreadcrumb('system_slept', { suspendedForMs })
    }
    publishSystemResume()
  }

  // The heartbeat can recover a missed OS resume without going through onResume.
  const unsubscribeResume = onSystemResume(() => {
    suspendedAt = null
    for (const window of getWindows()) {
      if (!window.isDestroyed()) {
        window.webContents.send(SYSTEM_RESUMED_CHANNEL)
      }
    }
  })

  const onActivity = (): void => {
    if (getSystemPowerState() === 'suspended') {
      onResume()
    }
  }

  const standbyListeners: [string, (...args: unknown[]) => void][] = []
  if (platform === 'win32') {
    const onLockScreen = (): void => {
      recordCrashBreadcrumb('system_power_event', { event: 'lock-screen' })
    }
    const onUnlockScreen = (): void => {
      recordCrashBreadcrumb('system_power_event', { event: 'unlock-screen' })
      onActivity()
    }
    const onSpeedLimitChange = (details?: unknown): void => {
      const limit = readNumericLimit(details)
      recordCrashBreadcrumb('system_power_event', {
        event: 'speed-limit-change',
        ...(limit === undefined ? {} : { limit })
      })
    }
    standbyListeners.push(
      ['lock-screen', onLockScreen],
      ['unlock-screen', onUnlockScreen],
      ['speed-limit-change', onSpeedLimitChange]
    )
  } else if (platform === 'darwin') {
    const onUserResign = (): void => {
      recordCrashBreadcrumb('system_power_event', { event: 'user-did-resign-active' })
    }
    const onThermalChange = (details?: unknown): void => {
      const state = readThermalState(details)
      recordCrashBreadcrumb('system_power_event', {
        event: 'thermal-state-change',
        ...(state ? { state } : {})
      })
    }
    standbyListeners.push(
      ['user-did-resign-active', onUserResign],
      ['thermal-state-change', onThermalChange],
      ['unlock-screen', onActivity],
      ['user-did-become-active', onActivity]
    )
  } else {
    standbyListeners.push(['unlock-screen', onActivity])
  }
  for (const [event, listener] of standbyListeners) {
    resumeSource.on(event, listener)
  }

  activitySource?.on('browser-window-focus', onActivity)
  resumeSource.on('suspend', onSuspend)
  resumeSource.on('resume', onResume)
  return () => {
    resumeSource.off('suspend', onSuspend)
    resumeSource.off('resume', onResume)
    activitySource?.off('browser-window-focus', onActivity)
    unsubscribeResume()
    for (const [event, listener] of standbyListeners) {
      resumeSource.off(event, listener)
    }
  }
}
