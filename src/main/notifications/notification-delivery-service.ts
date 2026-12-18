// Set tray attention before gates and fan out to phones before desktop early returns.
import type { BrowserWindow } from 'electron'
import type {
  NotificationDispatchRequest,
  NotificationDispatchResult,
  NotificationSettings
} from '../../shared/notifications/notification-settings-types'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import {
  buildNotificationOptions,
  notificationNeedsSlackReplyCheck
} from '../ipc/notifications/notification-options'
import { translateMain } from '../i18n/main-i18n'
import { reserveNotificationCooldown } from '../../shared/notifications/notification-burst-cooldown'
import { toHostSessionPaneKey } from '../../shared/workspace-layout/terminal-surface-id'
import { isQuietBotResult } from '../../shared/bot-quiet-result'
import {
  alertsOnViewedPrompts,
  isNotificationSourceEnabled
} from '../../shared/notifications/notification-source-gate'
import { notificationDeliveryId } from '../../shared/notifications/notification-delivery-id'
import { unscopeSharedFolderWorkspaceKey } from '../../shared/workspace/identity/shared-folder-workspace-id'

type NativeNotificationReservation = {
  isCurrent: () => boolean
  release: () => void
}

export type NotificationDeliveryDependencies = {
  readNotificationSettings: () => NotificationSettings
  findActiveWindow: (request?: NotificationDispatchRequest) => BrowserWindow | null
  isWindowVisible: (window: BrowserWindow | null) => boolean
  setTrayAttention: (attention: boolean) => void
  isNotificationSupported: () => boolean
  dispatchMobileNotification: OrcaRuntimeService['dispatchMobileNotification'] | null
  readAuthorizationStatus: () => Promise<
    'authorized' | 'denied' | 'not-determined' | 'unknown' | null
  >
  recordDeliveryOutcome: (outcome: 'delivered' | 'failed') => void
  deliverNative: (
    request: NotificationDispatchRequest,
    options: ReturnType<typeof buildNotificationOptions>,
    settings: NotificationSettings
  ) => NotificationDispatchResult | Promise<NotificationDispatchResult>
  platform: NodeJS.Platform
  now: () => number
  reserveNative?: (
    request: NotificationDispatchRequest
  ) => NativeNotificationReservation | undefined
  wasRead?: (request: NotificationDispatchRequest) => boolean
  /** This desktop already took a banner for this id, and one side was a displayed completion. */
  isDesktopDuplicate?: (request: NotificationDispatchRequest) => boolean
  /** The prompt was answered before its dispatch arrived, so a viewer has no banner to keep. */
  promptWasSettled?: (request: NotificationDispatchRequest) => boolean
  /** Called for each actual desktop banner or mobile alert. */
  recordAnnounced?: (request: NotificationDispatchRequest, channel: 'mobile' | 'desktop') => void
  /** Whether the chat behind a structured notification answers a Slack thread. */
  repliesInSlack?: (sessionId: string) => boolean
  /** Authoritative local check for bot chats when the renderer's bot catalog is not yet hydrated. */
  isBotSession?: (request: NotificationDispatchRequest) => boolean
}

export type NotificationDeliveryService = {
  dispatch: (
    request: NotificationDispatchRequest
  ) => NotificationDispatchResult | Promise<NotificationDispatchResult>
}

export function createNotificationDeliveryService(
  deps: NotificationDeliveryDependencies
): NotificationDeliveryService {
  const recentDesktopNotifications = new Map<string, number>()
  const recentMobileNotifications = new Map<string, number>()

  // Keyed news is announced once by its producer, so only its own repeat may collapse it.
  const dedupeKeyFor = (request: NotificationDispatchRequest): string =>
    JSON.stringify([
      request.executionHost,
      request.attentionKey ?? request.worktreeId ?? request.worktreeLabel ?? 'global'
    ])

  const deliverNativeAndRecord = (
    request: NotificationDispatchRequest,
    options: ReturnType<typeof buildNotificationOptions>,
    settings: NotificationSettings,
    reservation?: NativeNotificationReservation
  ): NotificationDispatchResult | Promise<NotificationDispatchResult> => {
    const recordIfDelivered = (result: NotificationDispatchResult): NotificationDispatchResult => {
      if (result.delivered && reservation?.isCurrent() === false) {
        return { delivered: false, reason: 'already-read' }
      }
      if (result.delivered) {
        deps.recordAnnounced?.(request, 'desktop')
      }
      return result
    }
    const result = deps.deliverNative(request, options, settings)
    return result instanceof Promise ? result.then(recordIfDelivered) : recordIfDelivered(result)
  }

  return {
    dispatch: (request) => {
      if (request.executionHost && request.notificationId) {
        request = {
          ...request,
          notificationId: notificationDeliveryId(request.notificationId, request.executionHost)
        }
      }
      const settings = deps.readNotificationSettings()
      if (
        request.viewedPrompt &&
        (!alertsOnViewedPrompts(settings) ||
          request.structuredOrigin?.cause.kind !== 'prompt' ||
          deps.promptWasSettled?.(request))
      ) {
        request = { ...request, viewedPrompt: undefined }
      }
      if (
        request.displayedCompletion &&
        (!settings.notifyViewedConversationCompletion ||
          request.source !== 'agent-task-complete' ||
          request.surface !== 'agent-session' ||
          request.viewedPrompt ||
          request.structuredOrigin?.cause.kind !== 'completion')
      ) {
        request = { ...request, displayedCompletion: undefined }
      }
      // Another window's late copy of a displayed completion must not ring twice; off keeps base dedupe.
      if (settings.notifyViewedConversationCompletion && deps.isDesktopDuplicate?.(request)) {
        return { delivered: false, reason: 'cooldown' }
      }
      // A displayed completion still owes phones nothing once any view covered it.
      const alreadyRead =
        deps.wasRead?.(
          request.displayedCompletion ? { ...request, displayedCompletion: undefined } : request
        ) === true
      if (
        !request.viewedPrompt &&
        (request.displayedCompletion ? deps.wasRead?.(request) === true : alreadyRead)
      ) {
        return { delivered: false, reason: 'already-read' }
      }
      const isBotSession =
        request.source === 'agent-task-complete' &&
        (request.agentBotSession === true || deps.isBotSession?.(request) === true)
      if (
        isBotSession &&
        request.agentState === 'done' &&
        (request.agentTurnOutcome === undefined || request.agentTurnOutcome === 'success') &&
        request.agentLastAssistantMessage &&
        isQuietBotResult(request.agentLastAssistantMessage)
      ) {
        return { delivered: false, reason: 'quiet-bot-reply' }
      }
      // Desktop gates must not suppress tray attention.
      if (request.source === 'agent-task-complete' || request.source === 'terminal-bell') {
        if (!deps.isWindowVisible(deps.findActiveWindow(request))) {
          deps.setTrayAttention(true)
        }
      }

      const hostMuted =
        request.notificationSourceId !== undefined &&
        settings.mutedNotificationSourceIds.includes(request.notificationSourceId)
      // Machine mutes leave mobile eligibility and its cooldown unchanged.
      const desktopAllowed = isNotificationSourceEnabled(
        settings,
        request.source,
        request.agentState
      )

      let notificationOptions: ReturnType<typeof buildNotificationOptions> | undefined
      const readNotificationOptions = (): ReturnType<typeof buildNotificationOptions> => {
        if (!notificationOptions) {
          const sessionId = request.structuredOrigin?.sessionId
          const agentRepliesInSlack =
            sessionId &&
            notificationNeedsSlackReplyCheck(request) &&
            deps.repliesInSlack?.(sessionId)
              ? true
              : undefined
          notificationOptions = buildNotificationOptions(
            agentRepliesInSlack || (isBotSession && !request.agentBotSession)
              ? {
                  ...request,
                  ...(agentRepliesInSlack ? { agentRepliesInSlack: true as const } : {}),
                  ...(isBotSession ? { agentBotSession: true as const } : {})
                }
              : request,
            translateMain
          )
        }
        return notificationOptions
      }

      // Desktop focus need not silence phones; execution hosts retire their own delivered alerts.
      // A viewed prompt the user already read alerts only this desktop, never phones.
      if (
        !request.mobileDeliveredByHost &&
        !alreadyRead &&
        deps.dispatchMobileNotification &&
        request.source !== 'test'
      ) {
        if (
          reserveNotificationCooldown(
            recentMobileNotifications,
            JSON.stringify([
              desktopAllowed,
              request.source,
              request.agentState,
              dedupeKeyFor(request)
            ]),
            deps.now()
          )
        ) {
          const options = readNotificationOptions()
          const mobileWorktreeId = request.worktreeId
            ? unscopeSharedFolderWorkspaceKey(request.worktreeId)
            : request.worktreeId
          const mobileStructuredOrigin = request.structuredOrigin
            ? {
                ...request.structuredOrigin,
                scope: {
                  ...request.structuredOrigin.scope,
                  workspaceId: unscopeSharedFolderWorkspaceKey(
                    request.structuredOrigin.scope.workspaceId
                  )
                }
              }
            : undefined
          deps.dispatchMobileNotification({
            type: 'notification',
            emittedAt: deps.now(),
            source: request.source,
            ...(!desktopAllowed ? { desktopAllowed: false } : {}),
            title: options.title,
            body: options.body,
            worktreeId: mobileWorktreeId,
            ...(request.workspaceExecutionHostId !== undefined
              ? { workspaceExecutionHostId: request.workspaceExecutionHostId }
              : {}),
            // The phone asks the execution host for tabs, which never name this window's mirror tabs.
            ...(request.paneKey ? { paneKey: toHostSessionPaneKey(request.paneKey) } : {}),
            ...(request.executionHost ? { executionHost: request.executionHost } : {}),
            ...(request.notificationId ? { notificationId: request.notificationId } : {}),
            // Push needs real agent state to distinguish input/completion and silence running agents.
            ...(request.agentState ? { agentState: request.agentState } : {}),
            ...(request.attentionKey ? { attentionKey: request.attentionKey } : {}),
            ...(mobileStructuredOrigin ? { structuredOrigin: mobileStructuredOrigin } : {})
          })
          deps.recordAnnounced?.(request, 'mobile')
        }
      }

      if (!desktopAllowed || hostMuted) {
        return {
          delivered: false,
          reason: !settings.enabled ? 'disabled' : hostMuted ? 'host-muted' : 'source-disabled'
        }
      }

      const browserWindow = deps.findActiveWindow(request)
      if (
        settings.suppressWhenFocused &&
        (request.isActiveWorktree || request.displayedCompletion) &&
        browserWindow &&
        // Why: Windows can report a minimized window as focused; only a shown window hides news,
        // by the same visibility rule as tray attention.
        deps.isWindowVisible(browserWindow) &&
        browserWindow.isFocused()
      ) {
        return { delivered: false, reason: 'suppressed-focus' }
      }

      // Explicit Settings tests bypass burst deduplication.
      if (request.source !== 'test') {
        // Collapse unkeyed worktree events across sources; attention keys isolate their own repeats.
        if (
          !reserveNotificationCooldown(
            recentDesktopNotifications,
            dedupeKeyFor(request),
            deps.now()
          )
        ) {
          return { delivered: false, reason: 'cooldown' }
        }
      }

      if (!deps.isNotificationSupported()) {
        return { delivered: false, reason: 'not-supported' }
      }

      const reservation = deps.reserveNative?.(request)
      const deliverNative = () =>
        deliverNativeAndRecord(request, readNotificationOptions(), settings, reservation)
      try {
        // macOS swallows denied/undecided notifications; allow the renderer fallback instead.
        const result =
          deps.platform !== 'darwin'
            ? deliverNative()
            : deps.readAuthorizationStatus().then((authorization) => {
                // Opting out during the wait lets any covering read cancel it again.
                const pending =
                  request.displayedCompletion &&
                  !deps.readNotificationSettings().notifyViewedConversationCompletion
                    ? { ...request, displayedCompletion: undefined }
                    : request
                if (
                  (!pending.viewedPrompt && deps.wasRead?.(pending)) ||
                  reservation?.isCurrent() === false
                ) {
                  return { delivered: false, reason: 'already-read' } as const
                }
                if (authorization === 'denied' || authorization === 'not-determined') {
                  deps.recordDeliveryOutcome('failed')
                  return { delivered: false, reason: 'blocked-by-system' } as const
                }
                return deliverNative()
              })
        if (result instanceof Promise) {
          return result.finally(() => reservation?.release())
        }
        reservation?.release()
        return result
      } catch (error) {
        reservation?.release()
        throw error
      }
    }
  }
}
