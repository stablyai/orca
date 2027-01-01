import {
  DESKTOP_PRESENCE_REPORT_INTERVAL_MS,
  NOTIFICATIONS_DESKTOP_PRESENCE_RUNTIME_CAPABILITY
} from '#shared/app-lifecycle/presence/desktop-client-presence'
import {
  BACKEND_DRIVE_MOUNTED_NOTIFY_CHANNEL,
  BACKEND_SYSTEM_RESUME_NOTIFY_CHANNEL,
  BACKEND_SYSTEM_SUSPEND_NOTIFY_CHANNEL,
  BACKEND_SYSTEM_UNLOCK_NOTIFY_CHANNEL,
  BACKEND_WINDOW_FOCUSED_NOTIFY_CHANNEL
} from '#shared/backend/backend-control-lane'
import { lookForMissingPathsSoon } from '../filesystem/path-availability-watch'
import { setPRRefreshDesktopState } from '../github/pull-requests/refresh/pr-refresh-ease'
import {
  createDesktopPresenceReporter,
  listCapableSharedControlSockets
} from '../notifications/desktop-presence-reporter'
import { installBackgroundRunAwakeHold } from '../power/background-run-awake-hold'
import { publishSystemResume, publishSystemSuspend } from '../power/system-power-lifecycle'
import { recordWakeSignal } from '../power/wake-signal-clock'
import { onRemoteRuntimeConnectionReady } from '../runtime/environments/connections/runtime-environment-connection-ready'
import { onRuntimeEnvironmentStatusPublished } from '../runtime/environments/status/runtime-environment-status-owner'
import type { BackendCoreIpcHost } from './backend-core-ipc-host'
import type { BackendRuntimeCoreIpcHostParams } from '#shared/backend/backend-runtime-contract'

const RETRY_MS = 5_000

export function installBackendPowerSignals({
  registrar,
  callHost
}: {
  registrar: Pick<BackendCoreIpcHost['registrar'], 'on' | 'removeListener'>
  callHost: (params: BackendRuntimeCoreIpcHostParams) => Promise<unknown>
}): () => void {
  const holds = forwardBackgroundRuns(callHost)
  let away: boolean | undefined
  let hot = false
  let disposed = false
  let keepalive: ReturnType<typeof setTimeout> | undefined
  let keepaliveAt = 0
  let pendingReport: ReturnType<typeof setTimeout> | undefined
  const clearPendingReport = (): void => {
    if (pendingReport) {
      clearTimeout(pendingReport)
      pendingReport = undefined
    }
  }
  const scheduleReportSoon = (): void => {
    if (disposed || pendingReport || (keepalive && keepaliveAt - performance.now() <= RETRY_MS)) {
      return
    }
    pendingReport = setTimeout(() => {
      pendingReport = undefined
      reporter.tick()
    }, RETRY_MS)
    pendingReport.unref?.()
  }
  const reporter = createDesktopPresenceReporter({
    readAway: () => away,
    listTargets: listCapableSharedControlSockets,
    onReportFailed: scheduleReportSoon
  })
  const tickNow = (): void => {
    clearPendingReport()
    reporter.tick()
  }
  const scheduleKeepalive = (): void => {
    if (disposed) {
      return
    }
    if (keepalive) {
      clearTimeout(keepalive)
    }
    keepaliveAt = performance.now() + DESKTOP_PRESENCE_REPORT_INTERVAL_MS
    keepalive = setTimeout(() => {
      keepalive = undefined
      scheduleKeepalive()
      tickNow()
      holds.sync()
    }, DESKTOP_PRESENCE_REPORT_INTERVAL_MS)
    keepalive.unref?.()
  }
  const sample = (_event: unknown, idle: unknown, thermal: unknown): void => {
    holds.connected()
    const nextAway = typeof idle === 'boolean' ? idle : undefined
    const awayChanged = nextAway !== away
    away = nextAway
    hot = thermal === true
    setPRRefreshDesktopState({ away: away === true, hot })
    if (awayChanged) {
      scheduleKeepalive()
    }
    tickNow()
  }
  const suspend = (): void => {
    publishSystemSuspend()
    scheduleKeepalive()
    tickNow()
  }
  const resume = (): void => {
    if (process.platform === 'darwin') {
      recordWakeSignal('resume')
    }
    publishSystemResume()
    scheduleKeepalive()
    tickNow()
  }
  const focus = (): void => setPRRefreshDesktopState({ away: false, hot })
  const unlock = (): void => {
    if (process.platform === 'darwin') {
      recordWakeSignal('unlock-screen')
    }
    focus()
  }
  const stopReady = onRemoteRuntimeConnectionReady(scheduleReportSoon)
  const stopStatus = onRuntimeEnvironmentStatusPublished((snapshot) => {
    if (
      snapshot.status?.capabilities?.includes(NOTIFICATIONS_DESKTOP_PRESENCE_RUNTIME_CAPABILITY)
    ) {
      scheduleReportSoon()
    }
  })
  registrar.on('system:presence', sample)
  registrar.on(BACKEND_SYSTEM_SUSPEND_NOTIFY_CHANNEL, suspend)
  registrar.on(BACKEND_SYSTEM_RESUME_NOTIFY_CHANNEL, resume)
  registrar.on(BACKEND_DRIVE_MOUNTED_NOTIFY_CHANNEL, lookForMissingPathsSoon)
  registrar.on(BACKEND_SYSTEM_UNLOCK_NOTIFY_CHANNEL, unlock)
  registrar.on(BACKEND_WINDOW_FOCUSED_NOTIFY_CHANNEL, focus)
  scheduleKeepalive()
  tickNow()
  return () => {
    disposed = true
    if (keepalive) {
      clearTimeout(keepalive)
      keepalive = undefined
    }
    clearPendingReport()
    stopReady()
    stopStatus()
    registrar.removeListener?.('system:presence', sample)
    registrar.removeListener?.(BACKEND_SYSTEM_SUSPEND_NOTIFY_CHANNEL, suspend)
    registrar.removeListener?.(BACKEND_SYSTEM_RESUME_NOTIFY_CHANNEL, resume)
    registrar.removeListener?.(BACKEND_DRIVE_MOUNTED_NOTIFY_CHANNEL, lookForMissingPathsSoon)
    registrar.removeListener?.(BACKEND_SYSTEM_UNLOCK_NOTIFY_CHANNEL, unlock)
    registrar.removeListener?.(BACKEND_WINDOW_FOCUSED_NOTIFY_CHANNEL, focus)
    holds.dispose()
  }
}

function forwardBackgroundRuns(
  callHost: (params: BackendRuntimeCoreIpcHostParams) => Promise<unknown>
) {
  let runs = 0
  let sequence = 0
  let sent: boolean | undefined = false
  let connected = false
  let retry: ReturnType<typeof setTimeout> | undefined
  const clearRetry = (): void => {
    if (retry) {
      clearTimeout(retry)
      retry = undefined
    }
  }
  const sync = (): void => {
    const held = runs > 0
    if (!connected || held === sent) {
      return
    }
    clearRetry()
    sent = held
    const current = ++sequence
    void callHost({ op: 'backgroundRunAwake', sequence: current, held }).catch(() => {
      if (sequence === current) {
        sent = undefined
        if (connected && !retry) {
          retry = setTimeout(() => {
            retry = undefined
            sync()
          }, RETRY_MS)
          retry.unref?.()
        }
      }
    })
  }
  installBackgroundRunAwakeHold(() => {
    runs++
    sync()
    let released = false
    return () => {
      if (!released && runs > 0) {
        released = true
        runs--
        sync()
      }
    }
  })
  return {
    sync,
    connected() {
      connected = true
      sync()
    },
    dispose() {
      clearRetry()
      installBackgroundRunAwakeHold(null)
      runs = 0
      sync()
      connected = false
    }
  }
}
