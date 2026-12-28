import type { PersistedUIState } from '#shared/orca-profiles/persisted-ui-state-types'
import { notificationWasAcknowledged } from '#shared/notifications/notification-attention-acknowledgement'
import {
  structuredPromptWasSettled,
  type StructuredAttentionState
} from '#shared/agent-session/view/agent-session-attention'
import { resolvedNotificationWorkspace } from '../../notifications/notification-workspace'
import type { NotificationDeliveryService } from '../../notifications/notification-delivery-service'
import { scopeNotificationRequestToOwner } from './notification-owner-routing'
import type { BrowserWindow, WebContents } from 'electron'
import {
  BACKEND_RUNTIME_CONTROL_INVOKE_METHOD,
  BACKEND_RUNTIME_CONTROL_NOTIFY_METHOD
} from '#shared/backend/backend-control-lane'
import {
  NOTIFICATION_FACTS,
  NOTIFICATION_PHONE,
  NotificationFactsSchema,
  type NotificationEvent
} from '#shared/backend/backend-notifications'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import type {
  NotificationDispatchRequest,
  NotificationDispatchResult,
  NotificationAttentionAcknowledgement
} from '#shared/notifications/notification-settings-types'
import type { NotificationPhoneMessage } from '../../backend/backend-notifications'
import type { NativeSettingsProjection } from '../../core-desktop/native-settings-projection'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { BackendRuntimeControlClient } from '../runtime-client/backend-runtime-forwarding'
import { registerNotificationHandlers } from './notifications'
import { triggerStartupNotificationRegistration } from './startup-notification-registration'

let receive: ((event: NotificationEvent) => void) | undefined

export function receiveNotificationEvent(event: NotificationEvent): void {
  receive?.(event)
}

export type BackendNotificationBridge = Pick<
  OrcaRuntimeService,
  NotificationPhoneMessage['method']
> & {
  pending: ReturnType<typeof createPendingDispatches>
  listen(listener: (event: NotificationEvent) => void): void
}

function ask(
  backend: BackendRuntimeControlClient,
  request: NotificationDispatchRequest | 'startup'
) {
  const controller = new AbortController()
  return withTimeout(
    backend.callRuntimeControl(
      BACKEND_RUNTIME_CONTROL_INVOKE_METHOD,
      {
        channel: NOTIFICATION_FACTS,
        senderId: 0,
        args: [request]
      },
      controller.signal
    ),
    2000,
    null
  ).finally(() => controller.abort())
}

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
): void {
  const send = (message: NotificationPhoneMessage) => {
    void backend
      .callRuntimeControl(BACKEND_RUNTIME_CONTROL_NOTIFY_METHOD, {
        channel: NOTIFICATION_PHONE,
        senderId: 0,
        args: [message]
      })
      .catch(() => {})
  }
  registerNotificationHandlers(notificationStore(settings), undefined, {
    pending: createPendingDispatches(backend),
    listen(listener) {
      receive = listener
    },
    dispatchMobileNotification: (payload) =>
      send({ method: 'dispatchMobileNotification', args: [payload] }),
    dismissMobileNotification: (id) => send({ method: 'dismissMobileNotification', args: [id] }),
    retireNotificationAttention: (...args) => send({ method: 'retireNotificationAttention', args }),
    reconcileStructuredPromptAttention: (state) => {
      receive?.({ settled: state })
      send({ method: 'reconcileStructuredPromptAttention', args: [state] })
    }
  })
}

export function registerBackendStartupNotification(
  win: BrowserWindow,
  settings: NativeSettingsProjection,
  backend: BackendRuntimeControlClient
): void {
  if (process.platform !== 'darwin') {
    return
  }
  const check = async () => {
    if ((await ask(backend, 'startup')) === true && !win.isDestroyed()) {
      triggerStartupNotificationRegistration(notificationStore(settings))
    }
  }
  if (win.isVisible()) {
    void check()
  } else {
    win.once('show', check)
  }
}

// A read can arrive while the backend is answering, before the native registry sees the request.
function createPendingDispatches(backend: BackendRuntimeControlClient) {
  const pending = new Set<NotificationDispatchRequest>()
  const cancel = (matches: (request: NotificationDispatchRequest) => boolean) => {
    for (const request of pending) {
      if (matches(request)) {
        pending.delete(request)
      }
    }
  }
  return {
    acknowledge(
      acknowledgement: NotificationAttentionAcknowledgement,
      host?: NotificationDispatchRequest['executionHost'],
      explicitPane?: string
    ) {
      cancel(
        (request) =>
          (explicitPane
            ? request.paneKey === explicitPane
            : !request.viewedPrompt || !!acknowledgement.worktree) &&
          notificationWasAcknowledged(
            { ...request, origin: request.structuredOrigin },
            acknowledgement,
            host
          )
      )
    },
    settle(state: StructuredAttentionState) {
      cancel(
        (request) =>
          !!request.viewedPrompt &&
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
    async dispatch(
      sender: WebContents,
      args: NotificationDispatchRequest,
      delivery: Promise<NotificationDeliveryService>
    ): Promise<NotificationDispatchResult> {
      pending.add(args)
      try {
        const [service, reply] = await Promise.all([delivery, ask(backend, args)])
        if (!pending.has(args)) {
          return { delivered: false, reason: 'already-read' }
        }
        const facts = NotificationFactsSchema.safeParse(reply).data
        if (facts && !facts.owner) {
          return { delivered: false, reason: 'host-muted' }
        }
        const request = {
          ...args,
          ...(facts?.workspace && { [resolvedNotificationWorkspace]: facts.workspace }),
          ...(facts?.bot && { agentBotSession: true as const }),
          ...(facts?.slack && { agentRepliesInSlack: true as const })
        }
        return await service.dispatch(scopeNotificationRequestToOwner(sender, request))
      } finally {
        pending.delete(args)
      }
    }
  }
}
