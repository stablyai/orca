import { setTimeout as delay } from 'node:timers/promises'
import type { StructuredAttentionState } from '#shared/agent-session/view/agent-session-attention'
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
import {
  createNotificationChatFacts,
  isQuietBotReply
} from '../notifications/notification-chat-facts'
import { notificationNeedsSlackReplyCheck } from '../notifications/notification-options'
import { resolveNotificationWorkspace } from '../notifications/notification-workspace'
import type { Store } from '../persistence/loading-store/store'
import { translateMain } from '../i18n/main-i18n'
import type { RuntimeDesktopSurface } from '../runtime/construction/runtime-desktop-surface'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'

export function createBackendNoticeSurface(
  notifyHost: (params: BackendRuntimeCoreIpcHostParams) => Promise<void>,
  readAway: (signal: AbortSignal) => Promise<unknown>
): Pick<
  RuntimeDesktopSurface,
  'showNotification' | 'removeNotifications' | 'requestDesktopAway' | 'translateNotification'
> {
  return {
    translateNotification: translateMain,
    showNotification(notice) {
      // Plugin requests have no owner notice id and still require a synchronous result.
      if (!notice.id) {
        return false
      }
      void notifyHost({ op: 'desktopNotice', notice: { ...notice, id: notice.id } })
      return true
    },
    removeNotifications(paneKey, ids) {
      void notifyHost({ op: 'removeNotices', paneKey, ids })
    },
    async requestDesktopAway(signal) {
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(5 * 60_000)])
      let retryMs = 250
      while (!deadline.aborted) {
        const attempt = AbortSignal.any([deadline, AbortSignal.timeout(5000)])
        const result = await readAway(attempt).catch(() => undefined)
        if (!attempt.aborted && typeof result === 'boolean') {
          return result
        }
        await delay(retryMs, undefined, { signal: deadline, ref: false }).catch(() => {})
        retryMs = Math.min(retryMs * 2, 5000)
      }
      return undefined
    }
  }
}

type Events = OrcaRuntimeService['parts']['events']
export type NotificationPhone = {
  dispatchMobileNotification: Events['mobileNotifications']['dispatch']
  dismissMobileNotification: Events['mobileNotifications']['dismiss']
  retireNotificationAttention: Events['mobileNotifications']['acknowledgeAttention']
  reconcileStructuredPromptAttention: (state: StructuredAttentionState) => void
}
type PhoneMethod = keyof NotificationPhone
export type NotificationPhoneMessage = {
  [K in PhoneMethod]: { method: K; args: Parameters<NotificationPhone[K]> }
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
      const owner =
        !!request.executionHost ||
        !request.paneKey ||
        isOwnerWorkPane(runtime, request.paneKey, request.worktreeId)
      const bot =
        request.source === 'agent-task-complete' &&
        !request.agentBotSession &&
        chat.isBotSession(request)
      return {
        owner,
        bot,
        phoneSnoozed:
          owner &&
          !isQuietBotReply(request, bot || !!request.agentBotSession) &&
          chat.isPhoneFinishSnoozed(request),
        slack:
          !!session && notificationNeedsSlackReplyCheck(request) && chat.repliesInSlack(session),
        workspace: resolveNotificationWorkspace(request, runtime.parts.catalog)
      }
    }
  )
  const phone = (_event: unknown, message: NotificationPhoneMessage) => {
    switch (message.method) {
      case 'dispatchMobileNotification':
        return runtime.parts.events.mobileNotifications.dispatch(...message.args)
      case 'dismissMobileNotification':
        return runtime.parts.events.mobileNotifications.dismiss(...message.args)
      case 'retireNotificationAttention':
        return runtime.parts.events.mobileNotifications.acknowledgeAttention(...message.args)
      case 'reconcileStructuredPromptAttention':
        return runtime.parts.events.promptSettlements.settle(message.args[0], 'desktop-queue')
    }
  }
  registrar.on(NOTIFICATION_PHONE, phone)
  const stopReads = runtime.parts.events.clientEvents.on(
    (event) => {
      if (event.type === 'notificationAttentionAcknowledged') {
        void notifyHost({ op: 'notificationEvent', event: { acknowledged: event.acknowledgement } })
      }
    },
    { consumesTerminalSideEffects: false }
  )
  const stopPrompts = runtime.parts.events.promptSettlements.onSettled((settled) => {
    void notifyHost({ op: 'notificationEvent', event: { settled } })
  })
  return () => {
    stopReads()
    stopPrompts()
    registrar.removeHandler?.(NOTIFICATION_FACTS)
    registrar.removeListener?.(NOTIFICATION_PHONE, phone)
  }
}
