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
  releaseNotificationCooldown,
  reserveNotificationCooldown
} from '../../../../../shared/notifications/notification-burst-cooldown'
import { notificationDeliveryId } from '../../../../../shared/notifications/notification-delivery-id'
import { notificationWasAcknowledged } from '../../../../../shared/notifications/notification-attention-acknowledgement'
import { buildNotificationOptions } from '../../../../../shared/notifications/notification-options'
import { translate } from '@/i18n/i18n'
import {
  isBrowserNotificationSupported,
  wasBrowserNotificationPermissionRequested
} from '@/lib/notifications/browser-notification-permission'
import { noopUnsubscribe, getBrowserPlatform } from '../web-storage'
import { handleWebNotificationClick } from './web-notification-click-routing'
import {
  createStructuredNotificationSettlement,
  dedupeKeyFor,
  getStoredNotificationSettings,
  isBrowserPageFocused,
  isQuietBotReply,
  isValidDispatchRequest,
  type ActiveBrowserNotification
} from './web-notification-dispatch-guards'

const BROWSER_NOTIFICATION_DISPLAY_CONFIRMATION_TIMEOUT_MS = 2500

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

  const structuredSettlement = createStructuredNotificationSettlement((predicate) =>
    dismissMatching((entry) => predicate(entry.request))
  )

  const dispatch = (
    raw: unknown
  ): NotificationDispatchResult | Promise<NotificationDispatchResult> => {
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
    if (structuredSettlement.wasAddressed(raw, args)) {
      return { delivered: false, reason: 'already-read' }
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
    const producerId = args.notificationId
    const tag = producerId ? notificationDeliveryId(producerId, args.executionHost) : undefined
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
      id: tag,
      paneKey: args.paneKey
    }
    activeNotifications.add(entry)
    const remove = (): boolean => activeNotifications.delete(entry)
    let settleDisplay: ((shown: boolean) => void) | undefined
    const finishDisplay = (shown: boolean): void => {
      settleDisplay?.(shown)
    }
    notification.onclose = () => {
      remove()
      finishDisplay(false)
    }
    notification.onerror = () => {
      releaseNotificationCooldown(recentNotifications, dedupeKey, now)
      remove()
      finishDisplay(false)
    }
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
    if (args.requireDisplayConfirmation) {
      return new Promise<NotificationDispatchResult>((resolve) => {
        let settled = false
        let timer: ReturnType<typeof setTimeout> | undefined
        const settle = (shown: boolean): void => {
          if (settled) {
            return
          }
          settled = true
          clearTimeout(timer)
          notification.onshow = null
          settleDisplay = undefined
          resolve(shown ? { delivered: true } : { delivered: false, reason: 'not-displayed' })
        }
        settleDisplay = settle
        notification.onshow = () => settle(true)
        timer = setTimeout(
          () => settle(false),
          BROWSER_NOTIFICATION_DISPLAY_CONFIRMATION_TIMEOUT_MS
        )
      })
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
      structuredSettlement.recordAcknowledgement(acknowledgement, executionHost)
      return Promise.resolve(
        dismissMatching((entry) => {
          if (entry.request.viewedPrompt && acknowledgement.worktree === undefined) {
            return false
          }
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
            entry.request.executionHost === executionHost &&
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
      structuredSettlement.recordDismissReads(structuredReads)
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
              (entry.request.viewedPrompt !== true || read.intent === 'explicit') &&
              notificationWasAcknowledged(
                { ...entry.request, origin: entry.request.structuredOrigin },
                { reads: [read] },
                read.executionHost
              )
          )
        })
      )
    },
    settleStructuredPrompts: structuredSettlement.settleStructuredPrompts,
    structuredChatClosed: structuredSettlement.structuredChatClosed,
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
