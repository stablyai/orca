import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group'
import {
  NOTIFICATION_FACTS,
  NOTIFICATION_PHONE,
  type NotificationFacts
} from '#shared/backend/backend-notifications'
import type { BackendRuntimeCoreIpcHostParams } from '#shared/backend/backend-runtime-contract'
import type { NotificationDispatchRequest } from '#shared/notifications/notification-settings-types'
import { isOwnerWorkPane } from '../bots/team-share/work-person'
import type { BackendCoreIpcHost } from './backend-core-ipc-host'
import { createNotificationChatFacts } from '../notifications/notification-chat-facts'
import { notificationNeedsSlackReplyCheck } from '../notifications/notification-options'
import { resolveNotificationWorkspace } from '../notifications/notification-workspace'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'

type PhoneMethod =
  | 'dispatchMobileNotification'
  | 'dismissMobileNotification'
  | 'retireNotificationAttention'
  | 'reconcileStructuredPromptAttention'
export type NotificationPhoneMessage = {
  [K in PhoneMethod]: { method: K; args: Parameters<OrcaRuntimeService[K]> }
}[PhoneMethod]

export function installBackendNotifications(
  {
    registrar,
    runtime,
    store
  }: { registrar: BackendCoreIpcHost['registrar']; runtime: OrcaRuntimeService; store: Store },
  notifyHost: (params: BackendRuntimeCoreIpcHostParams) => Promise<void>
): () => void {
  const chat = createNotificationChatFacts(store, isBotGroupMemberSession)
  registrar.handle(
    NOTIFICATION_FACTS,
    (_event, request: NotificationDispatchRequest | 'startup'): NotificationFacts | boolean => {
      if (request === 'startup') {
        return (
          !store.getUI().notificationPermissionRequested &&
          store.parts.preferences.getOnboarding().closedAt !== null &&
          store.parts.preferences.getOnboardingProgress().onboardingSettled !== false
        )
      }
      const session = request.structuredOrigin?.sessionId
      return {
        owner:
          !!request.executionHost ||
          !request.paneKey ||
          isOwnerWorkPane(runtime, request.paneKey, request.worktreeId),
        bot:
          request.source === 'agent-task-complete' &&
          !request.agentBotSession &&
          chat.isBotSession(request),
        slack:
          !!session && notificationNeedsSlackReplyCheck(request) && chat.repliesInSlack(session),
        workspace: resolveNotificationWorkspace(request, runtime.parts.catalog)
      }
    }
  )
  const phone = (_event: unknown, message: NotificationPhoneMessage) => {
    switch (message.method) {
      case 'dispatchMobileNotification':
        return runtime.dispatchMobileNotification(...message.args)
      case 'dismissMobileNotification':
        return runtime.dismissMobileNotification(...message.args)
      case 'retireNotificationAttention':
        return runtime.retireNotificationAttention(...message.args)
      case 'reconcileStructuredPromptAttention':
        return runtime.reconcileStructuredPromptAttention(...message.args)
    }
  }
  registrar.on(NOTIFICATION_PHONE, phone)
  const stopReads = runtime.onClientEvent(
    (event) => {
      if (event.type === 'notificationAttentionAcknowledged') {
        void notifyHost({ op: 'notificationEvent', event: { acknowledged: event.acknowledgement } })
      }
    },
    { consumesTerminalSideEffects: false }
  )
  const stopPrompts = runtime.onStructuredPromptsSettled((settled) => {
    void notifyHost({ op: 'notificationEvent', event: { settled } })
  })
  return () => {
    stopReads()
    stopPrompts()
    registrar.removeHandler?.(NOTIFICATION_FACTS)
    registrar.removeListener?.(NOTIFICATION_PHONE, phone)
  }
}
