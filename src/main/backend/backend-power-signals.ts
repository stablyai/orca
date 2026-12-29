import {
  BACKEND_SYSTEM_RESUME_NOTIFY_CHANNEL,
  BACKEND_SYSTEM_SUSPEND_NOTIFY_CHANNEL,
  BACKEND_SYSTEM_UNLOCK_NOTIFY_CHANNEL,
  BACKEND_WINDOW_FOCUSED_NOTIFY_CHANNEL
} from '#shared/backend/backend-control-lane'
import { setPRRefreshDesktopState } from '../github/pull-requests/refresh/pr-refresh-ease'
import { listCapableSharedControlSockets } from '../notifications/capable-shared-control-sockets'
import { startDesktopPresenceReporter } from '../notifications/desktop-presence-reporter'
import { installBackgroundRunAwakeHold } from '../power/background-run-awake-hold'
import { publishSystemResume, publishSystemSuspend } from '../power/system-power-lifecycle'
import { recordWakeSignal } from '../power/wake-signal-clock'
import type { BackendCoreIpcHost } from './backend-core-ipc-host'
import type { BackendRuntimeCoreIpcHostParams } from '#shared/backend/backend-runtime-contract'

export function installBackendPowerSignals({
  registrar,
  callHost
}: {
  registrar: Pick<BackendCoreIpcHost['registrar'], 'on' | 'removeListener'>
  callHost: (params: BackendRuntimeCoreIpcHostParams) => Promise<unknown>
}): () => void {
  const holds = forwardBackgroundRuns(callHost)
  let away: boolean | undefined
  let recent: boolean | undefined
  let hot = false
  const stop = startDesktopPresenceReporter({
    onSample: holds.sync,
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
        holds.connected()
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
  const sync = (): void => {
    const held = runs > 0
    if (!connected || held === sent) {
      return
    }
    sent = held
    const current = ++sequence
    void callHost({ op: 'backgroundRunAwake', sequence: current, held }).catch(() => {
      // Retry only the latest transition on the next presence tick if the control queue was full.
      if (sequence === current) {
        sent = undefined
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
      installBackgroundRunAwakeHold(null)
      runs = 0
      sync()
      connected = false
    }
  }
}
