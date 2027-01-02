import type { PersistedUIState } from '#shared/orca-profiles/persisted-ui-state-types'
import {
  notificationWasAcknowledged,
  unpositionedNotificationMatchesReadPane
} from '#shared/notifications/notification-attention-acknowledgement'
import {
  structuredPromptWasSettled,
  type StructuredAttentionState
} from '#shared/agent-session/view/agent-session-attention'
import type { NotificationDeliveryService } from '../../notifications/notification-delivery-service'
import { scopeNotificationRequestToOwner } from './notification-owner-routing'
import type { BrowserWindow, WebContents } from 'electron'
import type { NotificationEvent } from '#shared/backend/backend-notifications'
import { createNotificationRequests } from './backend-notification-requests'
import type {
  NotificationDispatchRequest,
  NotificationDispatchResult,
  NotificationAttentionAcknowledgement
} from '#shared/notifications/notification-settings-types'
import type { NotificationPhone } from '../../backend/backend-notifications'
import type { NativeSettingsProjection } from '../../core-desktop/native-settings-projection'
import type { BackendRuntimeControlClient } from '../runtime-client/backend-runtime-forwarding'
import { registerNotificationHandlers } from './notifications'
import { triggerStartupNotificationRegistration } from './startup-notification-registration'

let receive: ((event: NotificationEvent) => void) | undefined

export function receiveNotificationEvent(event: NotificationEvent): void {
  receive?.(event)
}

export type BackendNotificationBridge = NotificationPhone & {
  pending: ReturnType<typeof createPendingDispatches>
  listen(listener: (event: NotificationEvent) => void): void
}

type Requests = ReturnType<typeof createNotificationRequests>

function notificationStore(settings: NativeSettingsProjection) {
  return {
    getSettings: settings.getSettings,
    getUI: settings.getUI,
    updateUI: (updates: Partial<PersistedUIState>) => {
      void settings.requestCoreWrite({ kind: 'ui', updates })
    }
  }
}

export function registerBackendNotifications(
  settings: NativeSettingsProjection,
  backend: BackendRuntimeControlClient
) {
  const requests = createNotificationRequests(backend)
  const { send } = requests
  registerNotificationHandlers(notificationStore(settings), undefined, {
    pending: createPendingDispatches(requests),
    listen(listener) {
      receive = listener
    },
    dispatchMobileNotification: (payload) =>
      send({ method: 'dispatchMobileNotification', args: [payload] }),
    dismissMobileNotification: (id) => send({ method: 'dismissMobileNotification', args: [id] }),
    retireNotificationAttention: (...args) => send({ method: 'retireNotificationAttention', args }),
    reconcileStructuredPromptAttention: (state) => {
      // Retire locally even when the backend cannot echo the settlement yet.
      receive?.({ settled: state })
      send({ method: 'reconcileStructuredPromptAttention', args: [state] })
    }
  })
  let hasSettings = false
  let connected = false
  return {
    settingsReady() {
      hasSettings = true
      requests.connectionChanged(connected)
    },
    connectionChanged(ready: boolean) {
      connected = ready
      requests.connectionChanged(ready && hasSettings)
    },
    windowReady(win: BrowserWindow) {
      if (process.platform !== 'darwin') {
        return
      }
      const check = () =>
        requests.startup(() => {
          if (!win.isDestroyed()) {
            triggerStartupNotificationRegistration(notificationStore(settings))
          }
        })
      if (win.isVisible()) {
        check()
      } else {
        win.once('show', check)
      }
    },
    dispose() {
      receive = undefined
      requests.dispose()
    }
  }
}

function createPendingDispatches(requests: Requests) {
  const { cancel } = requests
  return {
    acknowledge(
      acknowledgement: NotificationAttentionAcknowledgement,
      host?: NotificationDispatchRequest['executionHost'],
      explicitPane?: string
    ) {
      cancel((request) => {
        const announcement = { ...request, origin: request.structuredOrigin }
        return (
          (explicitPane
            ? request.paneKey === explicitPane
            : !request.viewedPrompt || !!acknowledgement.worktree) &&
          (notificationWasAcknowledged(announcement, acknowledgement, host) ||
            unpositionedNotificationMatchesReadPane(announcement, acknowledgement, host))
        )
      })
    },
    settle(state: StructuredAttentionState) {
      cancel((request) =>
        structuredPromptWasSettled(request.structuredOrigin, request.executionHost, state)
      )
    },
    closeChat(paneKey: string) {
      cancel((request) => !!request.viewedPrompt && request.paneKey === paneKey)
    },
    dismiss(ids: string[], paneKeys?: string[]) {
      cancel(
        (request) =>
          !request.structuredOrigin &&
          Boolean(
            (request.paneKey && paneKeys?.includes(request.paneKey)) ||
            (request.notificationId && ids.includes(request.notificationId))
          )
      )
    },
    dispatch(
      sender: WebContents,
      args: NotificationDispatchRequest,
      delivery: Promise<NotificationDeliveryService>
    ): Promise<NotificationDispatchResult> {
      return requests.dispatch(args, delivery, (request) =>
        scopeNotificationRequestToOwner(sender, request)
      )
    }
  }
}
