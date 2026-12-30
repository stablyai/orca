import { BACKEND_RUNTIME_CONTROL_NOTIFY_METHOD } from '#shared/backend/backend-control-lane'
import type { BackendSupervisor } from '../backend-desktop/backend-supervisor'
import { sendToMainWindow } from '../window/app-window-routing'
import type { DeepLinkState } from './deep-link-state'

export function syncBackendChats(backend: BackendSupervisor, links: DeepLinkState): void {
  void backend
    .callRuntimeControl(BACKEND_RUNTIME_CONTROL_NOTIFY_METHOD, {
      channel: 'app:publishStructuredAgentSessionsHeld',
      senderId: 0,
      args: []
    })
    .catch(() => {})
  if (links.hasPendingBotLink()) {
    sendToMainWindow('ui:botLinkPending')
  }
}
