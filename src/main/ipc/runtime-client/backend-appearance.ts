import { nativeTheme } from 'electron'
import {
  BACKEND_RUNTIME_CONTROL_NOTIFY_METHOD,
  BACKEND_SYSTEM_APPEARANCE_NOTIFY_CHANNEL
} from '#shared/backend/backend-control-lane'
import type { BackendSupervisor } from '../../backend-desktop/backend-supervisor'

export function forwardBackendAppearance(backend: Pick<BackendSupervisor, 'callRuntimeControl'>) {
  const publish = (): void => {
    void backend
      .callRuntimeControl(BACKEND_RUNTIME_CONTROL_NOTIFY_METHOD, {
        channel: BACKEND_SYSTEM_APPEARANCE_NOTIFY_CHANNEL,
        senderId: 0,
        args: [nativeTheme.shouldUseDarkColors]
      })
      .catch(() => {})
  }
  return (connected: boolean): void => {
    nativeTheme.off('updated', publish)
    if (connected) {
      nativeTheme.on('updated', publish)
      publish()
    }
  }
}
