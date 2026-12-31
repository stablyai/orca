import { app, powerMonitor } from 'electron'
import {
  BACKEND_RUNTIME_CONTROL_NOTIFY_METHOD,
  BACKEND_SYSTEM_RESUME_NOTIFY_CHANNEL,
  BACKEND_SYSTEM_UNLOCK_NOTIFY_CHANNEL,
  BACKEND_SYSTEM_SUSPEND_NOTIFY_CHANNEL,
  BACKEND_WSL_DISTRO_LAUNCHED_NOTIFY_CHANNEL,
  BACKEND_WSL_WINDOW_FOCUSED_NOTIFY_CHANNEL
} from '../../../shared/backend/backend-control-lane'
import { subscribeSystemPowerLifecycle } from '../../power/system-power-lifecycle'
import { onWslDistroLaunchSignal } from '../../wsl/discovery/wsl-distro-launch-signal'
import type { BackendRuntimeControlClient } from './backend-runtime-forwarding'

/** Windows only: forwards window focus and main-side WSL launch signals to the backend. */
export function forwardWslSignalsToBackend(
  backend: Pick<BackendRuntimeControlClient, 'callRuntimeControl'>,
  isQuitting: () => boolean
): () => void {
  if (process.platform !== 'win32') {
    return () => {}
  }
  const notify = (
    channel:
      | typeof BACKEND_WSL_WINDOW_FOCUSED_NOTIFY_CHANNEL
      | typeof BACKEND_WSL_DISTRO_LAUNCHED_NOTIFY_CHANNEL,
    args: unknown[]
  ): void => {
    if (isQuitting()) {
      return
    }
    void backend
      .callRuntimeControl(BACKEND_RUNTIME_CONTROL_NOTIFY_METHOD, {
        channel,
        senderId: 0,
        args
      })
      .catch(() => {})
  }
  const onFocus = (): void => notify(BACKEND_WSL_WINDOW_FOCUSED_NOTIFY_CHANNEL, [])
  app.on('browser-window-focus', onFocus)
  const stopLaunch = onWslDistroLaunchSignal((distro) =>
    notify(BACKEND_WSL_DISTRO_LAUNCHED_NOTIFY_CHANNEL, [distro])
  )
  return () => {
    app.off('browser-window-focus', onFocus)
    stopLaunch()
  }
}

/** Forwards OS sleep and wake lifecycle transitions from Electron main to the desktop backend. */
export function forwardSystemPowerSignalsToBackend(
  backend: Pick<BackendRuntimeControlClient, 'callRuntimeControl'>,
  isQuitting: () => boolean
): () => void {
  const notify = (
    channel:
      | typeof BACKEND_SYSTEM_SUSPEND_NOTIFY_CHANNEL
      | typeof BACKEND_SYSTEM_UNLOCK_NOTIFY_CHANNEL
      | typeof BACKEND_SYSTEM_RESUME_NOTIFY_CHANNEL
  ): void => {
    if (isQuitting()) {
      return
    }
    void backend
      .callRuntimeControl(BACKEND_RUNTIME_CONTROL_NOTIFY_METHOD, {
        channel,
        senderId: 0,
        args: []
      })
      .catch(() => {})
  }
  let initialized = false
  const unsubscribe = subscribeSystemPowerLifecycle({
    onSuspend: () => notify(BACKEND_SYSTEM_SUSPEND_NOTIFY_CHANNEL),
    onResume: () => {
      if (initialized) {
        notify(BACKEND_SYSTEM_RESUME_NOTIFY_CHANNEL)
      }
    }
  })
  initialized = true
  const unlock = () => notify(BACKEND_SYSTEM_UNLOCK_NOTIFY_CHANNEL)
  powerMonitor.on('unlock-screen', unlock)
  return () => {
    powerMonitor.off('unlock-screen', unlock)
    unsubscribe()
  }
}
