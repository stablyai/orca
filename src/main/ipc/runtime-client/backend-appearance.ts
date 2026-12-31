import { nativeTheme } from 'electron'
import {
  BACKEND_RUNTIME_CONTROL_NOTIFY_METHOD,
  BACKEND_SYSTEM_APPEARANCE_NOTIFY_CHANNEL
} from '#shared/backend/backend-control-lane'
import type { BackendSupervisor } from '../../backend-desktop/backend-supervisor'

export function forwardBackendAppearance(backend: Pick<BackendSupervisor, 'callRuntimeControl'>) {
  let lastDark: boolean | undefined
  const publish = (): void => {
    const dark = nativeTheme.shouldUseDarkColors
    if (dark === lastDark) {
      return
    }
    lastDark = dark
    void backend
      .callRuntimeControl(BACKEND_RUNTIME_CONTROL_NOTIFY_METHOD, {
        channel: BACKEND_SYSTEM_APPEARANCE_NOTIFY_CHANNEL,
        senderId: 0,
        args: [dark]
      })
      .catch(() => {
        // Not received, so the next update must send it even when it is the same.
        if (lastDark === dark) {
          lastDark = undefined
        }
      })
  }
  return (connected: boolean): void => {
    nativeTheme.off('updated', publish)
    if (connected) {
      lastDark = undefined
      nativeTheme.on('updated', publish)
      publish()
    }
  }
}
