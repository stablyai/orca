import { BrowserWindow, powerMonitor } from 'electron'
import { recordCrashBreadcrumb } from '../crash-reporting/breadcrumbs/crash-breadcrumb-store'
import { publishSystemResume, publishSystemSuspend } from './system-power-lifecycle'

export const SYSTEM_RESUMED_CHANNEL = 'system:resumed'

type PowerLifecycleEvent =
  | 'suspend'
  | 'resume'
  | 'lock-screen'
  | 'unlock-screen'
  | 'speed-limit-change'
  | 'user-did-resign-active'
  | 'thermal-state-change'

type ResumeEventSource = {
  on(event: PowerLifecycleEvent, listener: (...args: unknown[]) => void): unknown
  off(event: PowerLifecycleEvent, listener: (...args: unknown[]) => void): unknown
}

type ResumeBroadcastWindow = {
  isDestroyed(): boolean
  webContents: { send(channel: string): void }
}

type SystemResumeBroadcastOptions = {
  resumeSource?: ResumeEventSource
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
  const resumeSource = options.resumeSource ?? (powerMonitor as unknown as ResumeEventSource)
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
    suspendedAt = null
    if (suspendedForMs !== null && suspendedForMs >= MIN_REPORTABLE_SUSPEND_MS) {
      recordCrashBreadcrumb('system_slept', { suspendedForMs })
    }
    publishSystemResume()
    for (const window of getWindows()) {
      if (!window.isDestroyed()) {
        window.webContents.send(SYSTEM_RESUMED_CHANNEL)
      }
    }
  }

  const standbyListeners: [PowerLifecycleEvent, (...args: unknown[]) => void][] = []
  if (platform === 'win32') {
    const onLockScreen = (): void => {
      recordCrashBreadcrumb('system_power_event', { event: 'lock-screen' })
    }
    const onUnlockScreen = (): void => {
      recordCrashBreadcrumb('system_power_event', { event: 'unlock-screen' })
    }
    const onSpeedLimitChange = (details?: unknown): void => {
      const limit =
        details && typeof details === 'object' && 'limit' in details
          ? Number((details as { limit?: unknown }).limit)
          : undefined
      recordCrashBreadcrumb('system_power_event', {
        event: 'speed-limit-change',
        ...(limit !== undefined && Number.isFinite(limit) ? { limit } : {})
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
      const state =
        details && typeof details === 'object' && 'state' in details
          ? String((details as { state?: unknown }).state)
          : undefined
      recordCrashBreadcrumb('system_power_event', {
        event: 'thermal-state-change',
        ...(state ? { state } : {})
      })
    }
    standbyListeners.push(
      ['user-did-resign-active', onUserResign],
      ['thermal-state-change', onThermalChange]
    )
  }
  for (const [event, listener] of standbyListeners) {
    resumeSource.on(event, listener)
  }

  resumeSource.on('suspend', onSuspend)
  resumeSource.on('resume', onResume)
  return () => {
    resumeSource.off('suspend', onSuspend)
    resumeSource.off('resume', onResume)
    for (const [event, listener] of standbyListeners) {
      resumeSource.off(event, listener)
    }
  }
}
