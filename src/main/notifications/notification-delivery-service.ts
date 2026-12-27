// Set tray attention before gates and fan out to phones before desktop early returns.
import type { BrowserWindow } from 'electron'
import type {
  NotificationDispatchRequest,
  NotificationDispatchResult,
  NotificationSettings
} from '../../shared/notifications/notification-settings-types'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { buildNotificationOptions, notificationNeedsSlackReplyCheck } from './notification-options'
import { translateMain } from '../i18n/main-i18n'
import { agentPushTurnId } from '../runtime/push/mobile-push-delivery-policy'
import { isAgentNeedsInputAlert } from '../../shared/notifications/mobile-push-alert'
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
  isAppFocused: () => boolean
  setTrayAttention: (attention: boolean) => void
  isNotificationSupported: () => boolean
  dispatchMobileNotification: OrcaRuntimeService['dispatchMobileNotification'] | null
  readAuthorizationStatus: () => Promise<
    'authorized' | 'denied' | 'not-determined' | 'unknown' | null
  >
  /** Absent when the host can't report mic state; null results never suppress. */
  readMicActiveStatus?: () => Promise<boolean | null>
  recordDeliveryOutcome: (outcome: 'delivered' | 'failed') => void
  deliverNative: (
    request: NotificationDispatchRequest,
    options: ReturnType<typeof buildNotificationOptions>,
    settings: NotificationSettings,
    deliveryOptions?: { suppressSound?: boolean }
  ) => NotificationDispatchResult | Promise<NotificationDispatchResult>
  platform: NodeJS.Platform
  now: () => number
  reserveNative?: (
    request: NotificationDispatchRequest
  ) => NativeNotificationReservation | undefined
  wasRead?: (request: NotificationDispatchRequest) => boolean
  /** The prompt was answered before its dispatch arrived, so a viewer has no banner to keep. */
  promptWasSettled?: (request: NotificationDispatchRequest) => boolean
  /** Called for each actual desktop banner or mobile alert. */
  recordAnnounced?: (request: NotificationDispatchRequest) => void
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

  // Unkeyed worktree events collapse across sources, but a pane waiting for input yields only to its own alerts.
  const reserveDesktopCooldown = (request: NotificationDispatchRequest): boolean => {
    const now = deps.now()
    const workspaceKey = dedupeKeyFor(request)
    if (request.attentionKey || !request.paneKey) {
      return reserveNotificationCooldown(recentDesktopNotifications, workspaceKey, now)
    }
    const paneKey = JSON.stringify([workspaceKey, request.paneKey])
    const needsInput = isAgentNeedsInputAlert(request.source, request.agentState)
    const cooldownKey = needsInput ? paneKey : workspaceKey
    if (!reserveNotificationCooldown(recentDesktopNotifications, cooldownKey, now)) {
      return false
    }
    // Restart both windows so this pane's bell cannot repeat the alert.
    for (const key of [workspaceKey, paneKey]) {
      recentDesktopNotifications.delete(key)
      recentDesktopNotifications.set(key, now)
    }
    return true
  }

  const deliverNativeAndRecord = (
    request: NotificationDispatchRequest,
    options: ReturnType<typeof buildNotificationOptions>,
    settings: NotificationSettings,
    reservation?: NativeNotificationReservation,
    suppressSound = false
  ): NotificationDispatchResult | Promise<NotificationDispatchResult> => {
    const recordIfDelivered = (result: NotificationDispatchResult): NotificationDispatchResult => {
      if (result.delivered && reservation?.isCurrent() === false) {
        return { delivered: false, reason: 'already-read' }
      }
      if (result.delivered) {
        deps.recordAnnounced?.(request)
      }
      return result
    }
    const result = deps.deliverNative(request, options, settings, { suppressSound })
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
      const alreadyRead = deps.wasRead?.(request) === true
      if (alreadyRead && !request.viewedPrompt) {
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
        // Linux reports a window on another virtual desktop as visible, so focus decides there.
        const awayFromApp = deps.platform === 'linux' && !deps.isAppFocused()
        if (awayFromApp || !deps.isWindowVisible(deps.findActiveWindow(request))) {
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
        request.source !== 'test' &&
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
          ...(request.agentAttentionAt ? { agentTurnId: agentPushTurnId(request) } : {}),
          ...(request.attentionKey ? { attentionKey: request.attentionKey } : {}),
          ...(mobileStructuredOrigin ? { structuredOrigin: mobileStructuredOrigin } : {})
        })
        deps.recordAnnounced?.(request)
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
        request.isActiveWorktree &&
        browserWindow &&
        // Why: Windows can report a minimized window as focused; only a shown window hides news,
        // by the same visibility rule as tray attention.
        deps.isWindowVisible(browserWindow) &&
        browserWindow.isFocused()
      ) {
        return { delivered: false, reason: 'suppressed-focus' }
      }

      // Explicit Settings tests bypass burst deduplication.
      if (request.source !== 'test' && !reserveDesktopCooldown(request)) {
        return { delivered: false, reason: 'cooldown' }
      }

      if (!deps.isNotificationSupported()) {
        return { delivered: false, reason: 'not-supported' }
      }

      const reservation = deps.reserveNative?.(request)
      const deliverNative = (suppressSound = false) =>
        deliverNativeAndRecord(
          request,
          readNotificationOptions(),
          settings,
          reservation,
          suppressSound
        )
      // Only the sound is withheld on a call; the banner and its click action still deliver.
      const micActive =
        deps.platform === 'darwin' && settings.suppressWhileMicActive && deps.readMicActiveStatus
          ? deps.readMicActiveStatus()
          : Promise.resolve(null)
      try {
        // macOS swallows denied/undecided notifications; allow the renderer fallback instead.
        const result =
          deps.platform !== 'darwin'
            ? deliverNative()
            : deps.readAuthorizationStatus().then(async (authorization) => {
                if (
                  (!request.viewedPrompt && deps.wasRead?.(request)) ||
                  reservation?.isCurrent() === false
                ) {
                  return { delivered: false, reason: 'already-read' } as const
                }
                if (authorization === 'denied' || authorization === 'not-determined') {
                  deps.recordDeliveryOutcome('failed')
                  return { delivered: false, reason: 'blocked-by-system' } as const
                }
                return deliverNative((await micActive) === true)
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
