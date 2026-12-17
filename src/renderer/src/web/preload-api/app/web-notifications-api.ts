import type { PreloadApi } from '../../../../../preload/api-types'
import type {
  NotificationAttentionAcknowledgement,
  NotificationDeliveryProbeResult,
  NotificationDispatchRequest,
  NotificationDispatchResult,
  NotificationDismissResult,
  NotificationSettings,
  StructuredNotificationRead
} from '../../../../../shared/notifications/notification-settings-types'
import { isNotificationAttentionAcknowledgement } from '../../../../../shared/notifications/notification-settings-types'
import {
  alertsOnViewedPrompts,
  isNotificationSourceEnabled
} from '../../../../../shared/notifications/notification-source-gate'
import {
  isNotificationCooldownActive,
  reserveNotificationCooldown
} from '../../../../../shared/notifications/notification-burst-cooldown'
import { notificationWasAcknowledged } from '../../../../../shared/notifications/notification-attention-acknowledgement'
import { buildNotificationOptions } from '../../../../../shared/notifications/notification-options'
import { isQuietBotResult } from '../../../../../shared/bot-quiet-result'
import { translate } from '@/i18n/i18n'
import {
  isBrowserNotificationSupported,
  wasBrowserNotificationPermissionRequested
} from '@/lib/notifications/browser-notification-permission'
import { getDefaultNotificationSettings } from '../../../../../shared/notifications/notification-settings-defaults'
import { SETTINGS_STORAGE_KEY, noopUnsubscribe, getBrowserPlatform, readJson } from '../web-storage'
import { handleWebNotificationClick } from './web-notification-click-routing'

type ActiveBrowserNotification = {
  notification: Notification
  request: NotificationDispatchRequest
  id: string | undefined
  paneKey: string | undefined
}

const VALID_SOURCES: ReadonlySet<string> = new Set(['agent-task-complete', 'terminal-bell', 'test'])

function isOptionalString(value: unknown): boolean {
  return value === undefined || typeof value === 'string'
}

function getStoredNotificationSettings(): NotificationSettings {
  const defaults = getDefaultNotificationSettings()
  const stored = readJson<{ notifications?: Partial<NotificationSettings> }>(
    SETTINGS_STORAGE_KEY,
    {}
  )
  return { ...defaults, ...stored.notifications }
}

function isValidDispatchRequest(value: unknown): value is NotificationDispatchRequest {
  if (!value || typeof value !== 'object') {
    return false
  }
  const source = 'source' in value ? value.source : undefined
  if (typeof source !== 'string' || !VALID_SOURCES.has(source)) {
    return false
  }
  const worktreeId = 'worktreeId' in value ? value.worktreeId : undefined
  const paneKey = 'paneKey' in value ? value.paneKey : undefined
  const notificationId = 'notificationId' in value ? value.notificationId : undefined
  if (
    !isOptionalString(worktreeId) ||
    !isOptionalString(paneKey) ||
    !isOptionalString(notificationId)
  ) {
    return false
  }
  const isActiveWorktree = 'isActiveWorktree' in value ? value.isActiveWorktree : undefined
  return isActiveWorktree === undefined || typeof isActiveWorktree === 'boolean'
}

function dedupeKeyFor(request: NotificationDispatchRequest): string {
  return JSON.stringify([
    request.executionHost,
    request.attentionKey ?? request.worktreeId ?? request.worktreeLabel ?? 'global'
  ])
}

function isBrowserPageFocused(): boolean {
  return (
    typeof document !== 'undefined' && document.visibilityState === 'visible' && document.hasFocus()
  )
}

function isQuietBotReply(request: NotificationDispatchRequest): boolean {
  return (
    request.source === 'agent-task-complete' &&
    request.agentBotSession === true &&
    request.agentState === 'done' &&
    (request.agentTurnOutcome === undefined || request.agentTurnOutcome === 'success') &&
    typeof request.agentLastAssistantMessage === 'string' &&
    isQuietBotResult(request.agentLastAssistantMessage)
  )
}

export function createNotificationsApi(): NonNullable<Partial<PreloadApi>['notifications']> {
  const recentNotifications = new Map<string, number>()
  const activeNotifications = new Set<ActiveBrowserNotification>()

  const dismissMatching = (
    predicate: (entry: ActiveBrowserNotification) => boolean
  ): NotificationDismissResult => {
    let dismissed = 0
    for (const entry of activeNotifications) {
      if (!predicate(entry)) {
        continue
      }
      activeNotifications.delete(entry)
      try {
        entry.notification.close()
      } catch {
        // Why: already-dismissed browser notifications may throw on close.
      }
      dismissed += 1
    }
    return { dismissed }
  }

  const dispatch = (raw: unknown): NotificationDispatchResult => {
    if (!isValidDispatchRequest(raw)) {
      return { delivered: false, reason: 'invalid-request' }
    }
    let args = raw
    const settings: NotificationSettings = getStoredNotificationSettings()

    if (
      args.viewedPrompt &&
      (!alertsOnViewedPrompts(settings) || args.structuredOrigin?.cause.kind !== 'prompt')
    ) {
      args = { ...args, viewedPrompt: undefined }
    }

    if (!settings.enabled) {
      return { delivered: false, reason: 'disabled' }
    }
    const hostMuted =
      args.notificationSourceId !== undefined &&
      settings.mutedNotificationSourceIds.includes(args.notificationSourceId)
    if (hostMuted) {
      return { delivered: false, reason: 'host-muted' }
    }
    if (!isNotificationSourceEnabled(settings, args.source, args.agentState)) {
      return { delivered: false, reason: 'source-disabled' }
    }
    if (isQuietBotReply(args)) {
      return { delivered: false, reason: 'quiet-bot-reply' }
    }
    if (
      args.source !== 'test' &&
      settings.suppressWhenFocused &&
      args.isActiveWorktree &&
      isBrowserPageFocused()
    ) {
      return { delivered: false, reason: 'suppressed-focus' }
    }
    if (!isBrowserNotificationSupported()) {
      return { delivered: false, reason: 'not-supported' }
    }

    const permission = Notification.permission
    if (permission === 'denied') {
      return { delivered: false, reason: 'blocked-by-system' }
    }
    if (permission !== 'granted') {
      return { delivered: false, reason: 'not-displayed' }
    }

    const now = Date.now()
    const dedupeKey = args.source === 'test' ? null : dedupeKeyFor(args)
    if (
      dedupeKey !== null &&
      isNotificationCooldownActive(recentNotifications.get(dedupeKey), now)
    ) {
      return { delivered: false, reason: 'cooldown' }
    }

    const { title, body } = buildNotificationOptions(args, translate)
    const tag = args.notificationId || undefined
    let notification: Notification
    try {
      notification = new Notification(title, { body, ...(tag ? { tag } : {}) })
    } catch {
      return { delivered: false, reason: 'not-displayed' }
    }
    if (dedupeKey !== null) {
      reserveNotificationCooldown(recentNotifications, dedupeKey, now)
    }
    if (tag) {
      dismissMatching((entry) => entry.id === tag)
    }

    const entry: ActiveBrowserNotification = {
      notification,
      request: args,
      id: args.notificationId,
      paneKey: args.paneKey
    }
    activeNotifications.add(entry)
    const remove = (): boolean => activeNotifications.delete(entry)
    notification.onclose = remove
    notification.onerror = remove
    notification.onclick = () => {
      try {
        window.focus()
      } catch {
        // Why: browsers can refuse focus without a live window.
      }
      try {
        notification.close()
      } catch {
        // Why: close can fail when the notification is already gone.
      }
      remove()
      handleWebNotificationClick(args)
    }
    return { delivered: true }
  }

  return {
    getDesktopAwayState: async () => undefined,
    dispatch: (args) => Promise.resolve(dispatch(args)),
    acknowledgeAttention: (
      acknowledgement: NotificationAttentionAcknowledgement,
      executionHost?: NotificationDispatchRequest['executionHost']
    ): Promise<NotificationDismissResult> => {
      if (!isNotificationAttentionAcknowledgement(acknowledgement)) {
        return Promise.resolve({ dismissed: 0 })
      }
      return Promise.resolve(
        dismissMatching((entry) => {
          if (
            notificationWasAcknowledged(
              { ...entry.request, origin: entry.request.structuredOrigin },
              acknowledgement,
              executionHost
            )
          ) {
            return true
          }
          return (
            entry.request.structuredOrigin === undefined &&
            entry.paneKey !== undefined &&
            acknowledgement.reads.some((read) => read.paneKey === entry.paneKey)
          )
        })
      )
    },
    dismiss: (
      ids: string[],
      paneKeys?: string[],
      reads?: StructuredNotificationRead[]
    ): Promise<NotificationDismissResult> => {
      const idSet = new Set(Array.isArray(ids) ? ids.filter((id) => typeof id === 'string') : [])
      const structuredReads = (Array.isArray(reads) ? reads : []).filter(
        (read): read is StructuredNotificationRead => typeof read?.paneKey === 'string'
      )
      const paneKeySet = new Set<string>(
        [
          ...(Array.isArray(paneKeys) ? paneKeys : []),
          ...structuredReads.map((read) => read.paneKey)
        ].filter((paneKey): paneKey is string => typeof paneKey === 'string')
      )
      return Promise.resolve(
        dismissMatching((entry) => {
          if (entry.id !== undefined && idSet.has(entry.id)) {
            return true
          }
          if (entry.paneKey === undefined || !paneKeySet.has(entry.paneKey)) {
            return false
          }
          if (entry.request.structuredOrigin === undefined) {
            return true
          }
          return structuredReads.some(
            (read) =>
              read.paneKey === entry.paneKey &&
              notificationWasAcknowledged(
                { ...entry.request, origin: entry.request.structuredOrigin },
                { reads: [read] },
                read.executionHost
              )
          )
        })
      )
    },
    // The browser client relays nothing to phones, so there is nothing to settle.
    settleStructuredPrompts: () => Promise.resolve(),
    structuredChatClosed: () => Promise.resolve(),
    openSystemSettings: () => Promise.resolve(),
    getPermissionStatus: () => {
      const notificationAvailable = typeof Notification !== 'undefined'
      return Promise.resolve({
        supported: isBrowserNotificationSupported(),
        platform: getBrowserPlatform(),
        requested:
          notificationAvailable &&
          (Notification.permission !== 'default' || wasBrowserNotificationPermissionRequested())
      })
    },
    probeDelivery: (): Promise<NotificationDeliveryProbeResult> => {
      if (!isBrowserNotificationSupported()) {
        return Promise.resolve({ state: 'unsupported', authoritative: true })
      }
      switch (Notification.permission) {
        case 'granted':
          return Promise.resolve({ state: 'delivered', authoritative: true })
        case 'denied':
          return Promise.resolve({ state: 'blocked', authoritative: true })
        case 'default':
          return Promise.resolve({ state: 'awaiting-decision', authoritative: true })
      }
      return Promise.resolve({ state: 'awaiting-decision', authoritative: true })
    },
    playSound: () => Promise.resolve({ played: false, reason: 'missing-path' }),
    // The browser client's host never shows a native banner, so nothing asks it to play a sound.
    onPlayRequested: () => noopUnsubscribe
  }
}
