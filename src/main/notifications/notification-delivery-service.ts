// Set tray attention before gates and fan out to phones before desktop early returns.
import type { BrowserWindow } from 'electron'
import type {
  NotificationDispatchRequest,
  NotificationDispatchResult,
  NotificationSettings
} from '#shared/notifications/notification-settings-types'
import type { RuntimeMobileNotificationController } from '../runtime/push/notifications/runtime-mobile-notification-controller'
import { buildNotificationOptions, notificationNeedsSlackReplyCheck } from './notification-options'
import { translateMain } from '../i18n/main-i18n'
import { PhoneAlertFanout } from '../runtime/push/mobile-push-delivery-policy'
import { isAgentNeedsInputAlert } from '#shared/notifications/mobile-push-alert'
import {
  notificationSlotKey,
  reserveNotificationCooldown
} from '#shared/notifications/notification-burst-cooldown'
import { toHostSessionPaneKey } from '#shared/workspace-layout/terminal-surface-id'
import { isQuietBotReply } from './notification-chat-facts'
import {
  alertsOnViewedPrompts,
  isNotificationSourceEnabled
} from '#shared/notifications/notification-source-gate'
import { notificationDeliveryId } from '#shared/notifications/notification-delivery-id'
import { unscopeSharedFolderWorkspaceKey } from '#shared/workspace/identity/shared-folder-workspace-id'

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
  dispatchMobileNotification: RuntimeMobileNotificationController['dispatch'] | null
  isPhoneFinishSnoozed?: (request: NotificationDispatchRequest) => boolean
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
    request: NotificationDispatchRequest,
    phoneSnoozed?: boolean
  ) => NotificationDispatchResult | Promise<NotificationDispatchResult>
}

export function createNotificationDeliveryService(
  deps: NotificationDeliveryDependencies
): NotificationDeliveryService {
  const recentDesktopNotifications = new Map<string, number>()
  const mobileFanout = new PhoneAlertFanout()
  const toldDesktopFailures = new Set<string>()
  const toldPhoneFailures = new Set<string>()
  const terminalFailureKey = (request: NotificationDispatchRequest): string | null => {
    if (
      request.source !== 'agent-task-complete' ||
      request.surface === 'agent-session' ||
      request.agentTurnOutcome !== 'failure' ||
      !request.paneKey
    ) {
      return null
    }
    const stamp = request.thread?.faultAt ?? request.agentAttentionAt
    return stamp === undefined
      ? null
      : `${request.executionHost ?? ''}\0${toHostSessionPaneKey(request.paneKey)}\0${stamp}`
  }
  const rememberTerminalFailure = (told: Set<string>, key: string | null): void => {
    if (!key) {
      return
    }
    told.delete(key)
    told.add(key)
    if (told.size > 128) {
      told.delete(told.values().next().value!)
    }
  }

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
    const paneKey = notificationSlotKey(workspaceKey, request.paneKey)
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
    reservation?: NativeNotificationReservation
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
    const result = deps.deliverNative(request, options, settings)
    return result instanceof Promise ? result.then(recordIfDelivered) : recordIfDelivered(result)
  }

  return {
    dispatch: (request, phoneSnoozed) => {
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
      if (isQuietBotReply(request, isBotSession)) {
        return { delivered: false, reason: 'quiet-bot-reply' }
      }
      const failureKey = terminalFailureKey(request)
      const desktopTold = failureKey !== null && toldDesktopFailures.has(failureKey)
      const phoneTold = failureKey !== null && toldPhoneFailures.has(failureKey)
      // Desktop gates must not suppress tray attention.
      if (
        !desktopTold &&
        (request.source === 'agent-task-complete' || request.source === 'terminal-bell')
      ) {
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
      const mobile =
        !phoneTold &&
        !request.mobileDeliveredByHost &&
        !alreadyRead &&
        deps.dispatchMobileNotification &&
        request.source !== 'test' &&
        !(phoneSnoozed ?? deps.isPhoneFinishSnoozed?.(request)) &&
        mobileFanout.prepare(dedupeKeyFor(request), request, desktopAllowed, deps.now())
      if (mobile && deps.dispatchMobileNotification) {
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
          ...mobile,
          ...(request.attentionKey ? { attentionKey: request.attentionKey } : {}),
          ...(mobileStructuredOrigin ? { structuredOrigin: mobileStructuredOrigin } : {})
        })
        deps.recordAnnounced?.(request)
        rememberTerminalFailure(toldPhoneFailures, failureKey)
      }

      if (desktopTold) {
        return { delivered: false, reason: 'cooldown' }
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
      rememberTerminalFailure(toldDesktopFailures, failureKey)
      const deliverNative = () =>
        deliverNativeAndRecord(request, readNotificationOptions(), settings, reservation)
      try {
        // macOS swallows denied/undecided notifications; allow the renderer fallback instead.
        const result =
          deps.platform !== 'darwin'
            ? deliverNative()
            : deps.readAuthorizationStatus().then((authorization) => {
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
