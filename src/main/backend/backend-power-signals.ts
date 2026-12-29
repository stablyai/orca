import {
  BACKEND_SYSTEM_RESUME_NOTIFY_CHANNEL,
  BACKEND_SYSTEM_SUSPEND_NOTIFY_CHANNEL,
  BACKEND_SYSTEM_UNLOCK_NOTIFY_CHANNEL,
  BACKEND_WINDOW_FOCUSED_NOTIFY_CHANNEL
} from '#shared/backend/backend-control-lane'
import { setPRRefreshDesktopState } from '../github/pull-requests/refresh/pr-refresh-ease'
import {
  listCapableSharedControlSockets,
  startDesktopPresenceReporter
} from '../notifications/desktop-presence-reporter'
import { installBackgroundRunAwakeHold } from '../power/background-run-awake-hold'
import { publishSystemResume, publishSystemSuspend } from '../power/system-power-lifecycle'
import { recordWakeSignal } from '../power/wake-signal-clock'
import type { BackendCoreIpcHost } from './backend-core-ipc-host'
import type { BackendRuntimeCoreIpcHostParams } from '#shared/backend/backend-runtime-contract'

export function installBackendPowerSignals({
  registrar,
  notifyHost
}: {
  registrar: Pick<BackendCoreIpcHost['registrar'], 'on' | 'removeListener'>
  notifyHost: (params: BackendRuntimeCoreIpcHostParams) => Promise<void>
}): () => void {
  const stopHolds = forwardBackgroundRuns(notifyHost)
  let away: boolean | undefined
  let recent: boolean | undefined
  let hot = false
  const stop = startDesktopPresenceReporter({
    readAway: (seconds) => (seconds === undefined ? away : recent),
    listTargets: listCapableSharedControlSockets,
    subscribePowerEvents(handlers) {
      let locked = false
      const sample = (
        _event: unknown,
        idle: unknown,
        fresh: unknown,
        thermal: unknown,
        lock: unknown
      ): void => {
        away = typeof idle === 'boolean' ? idle : undefined
        recent = typeof fresh === 'boolean' ? fresh : undefined
        hot = thermal === true
        setPRRefreshDesktopState({ away: away === true, hot })
        if (locked !== (lock === true)) {
          locked = lock === true
          if (locked) {
            handlers.away()
          } else {
            handlers.back()
          }
        } else {
          handlers.tick()
        }
      }
      const suspend = (): void => {
        publishSystemSuspend()
        handlers.away()
      }
      const resume = (): void => {
        if (process.platform === 'darwin') {
          recordWakeSignal('resume')
        }
        publishSystemResume()
        handlers.back()
      }
      const focus = (): void => setPRRefreshDesktopState({ away: false, hot })
      const unlock = (): void => {
        if (process.platform === 'darwin') {
          recordWakeSignal('unlock-screen')
        }
        focus()
        handlers.back()
      }
      registrar.on('system:presence', sample)
      registrar.on(BACKEND_SYSTEM_SUSPEND_NOTIFY_CHANNEL, suspend)
      registrar.on(BACKEND_SYSTEM_RESUME_NOTIFY_CHANNEL, resume)
      registrar.on(BACKEND_SYSTEM_UNLOCK_NOTIFY_CHANNEL, unlock)
      registrar.on(BACKEND_WINDOW_FOCUSED_NOTIFY_CHANNEL, focus)
      return () => {
        registrar.removeListener?.('system:presence', sample)
        registrar.removeListener?.(BACKEND_SYSTEM_SUSPEND_NOTIFY_CHANNEL, suspend)
        registrar.removeListener?.(BACKEND_SYSTEM_RESUME_NOTIFY_CHANNEL, resume)
        registrar.removeListener?.(BACKEND_SYSTEM_UNLOCK_NOTIFY_CHANNEL, unlock)
        registrar.removeListener?.(BACKEND_WINDOW_FOCUSED_NOTIFY_CHANNEL, focus)
      }
    }
  })
  return () => {
    stop()
    stopHolds()
  }
}

function forwardBackgroundRuns(
  notifyHost: (params: BackendRuntimeCoreIpcHostParams) => Promise<void>
): () => void {
  let runs = 0
  let sequence = 0
  const setHeld = (held: boolean): void => {
    void notifyHost({ op: 'backgroundRunAwake', sequence: ++sequence, held })
  }
  installBackgroundRunAwakeHold(() => {
    if (++runs === 1) {
      setHeld(true)
    }
    let released = false
    return () => {
      if (!released && --runs === 0) {
        setHeld(false)
      }
      released = true
    }
  })

  return () => {
    installBackgroundRunAwakeHold(null)
    if (runs > 0) {
      setHeld(false)
    }
  }
}
