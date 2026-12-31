import { app } from 'electron'
import {
  BACKEND_RUNTIME_CONTROL_NOTIFY_METHOD,
  BACKEND_WSL_DISTRO_LAUNCHED_NOTIFY_CHANNEL,
  BACKEND_WINDOW_FOCUSED_NOTIFY_CHANNEL
} from '../../../shared/backend/backend-control-lane'
import { onWslDistroLaunchSignal } from '../../wsl/discovery/wsl-distro-launch-signal'
import type { BackendRuntimeControlClient } from './backend-runtime-forwarding'

/** Forwards window focus and Windows-only WSL launch signals to the backend. */
export function forwardFocusAndWslSignalsToBackend(
  backend: Pick<BackendRuntimeControlClient, 'callRuntimeControl'>,
  isQuitting: () => boolean
): () => void {
  const notify = (
    channel:
      | typeof BACKEND_WINDOW_FOCUSED_NOTIFY_CHANNEL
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
  const onFocus = (): void => notify(BACKEND_WINDOW_FOCUSED_NOTIFY_CHANNEL, [])
  app.on('browser-window-focus', onFocus)
  const stopLaunch =
    process.platform === 'win32'
      ? onWslDistroLaunchSignal((distro) =>
          notify(BACKEND_WSL_DISTRO_LAUNCHED_NOTIFY_CHANNEL, [distro])
        )
      : undefined
  return () => {
    app.off('browser-window-focus', onFocus)
    stopLaunch?.()
  }
}
