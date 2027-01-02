/** Share delivery, success sound and blocked-permission fallback across surfaces; callers own message content. Main applies banner preferences after mobile fanout, so callers cannot promise a banner. */
import { playDesktopNotificationSound } from '@/lib/notifications/desktop-notification-sound'
import { showBlockedNotificationFallbackToast } from '@/lib/notifications/blocked-notification-fallback'
import type {
  NotificationDispatchRequest,
  NotificationDispatchResult
} from '#shared/notifications/notification-settings-types'

type AgentAttentionNotificationSound = {
  customSoundId: string
  customSoundVolume: number | null
}

type AgentAttentionListener = (
  request: NotificationDispatchRequest,
  result: NotificationDispatchResult
) => void

const attentionListeners = new Set<AgentAttentionListener>()

// The person turned these off, or has already had this news.
const QUIET_REASONS: ReadonlySet<NotificationDispatchResult['reason']> = new Set([
  'source-disabled',
  'host-muted',
  'cooldown',
  'invalid-request',
  'already-read',
  'quiet-bot-reply'
])

/** Hears the same news a banner tells, also when the banner itself can't or needn't show. */
export function subscribeAgentAttention(listener: AgentAttentionListener): () => void {
  attentionListeners.add(listener)
  return () => attentionListeners.delete(listener)
}

export function deliverAgentAttentionNotification(
  request: NotificationDispatchRequest,
  sound: AgentAttentionNotificationSound,
  onResult?: (result: NotificationDispatchResult | null) => void
): void {
  void window.api.notifications
    .dispatch(request)
    .then((result) => {
      onResult?.(result)
      if (!QUIET_REASONS.has(result.reason)) {
        for (const listener of attentionListeners) {
          listener(request, result)
        }
      }
      if (result.delivered) {
        void playDesktopNotificationSound(sound.customSoundId, sound.customSoundVolume)
        return
      }
      // Surface blocked macOS permission in-app rather than silently losing the notification.
      if (result.reason === 'blocked-by-system') {
        showBlockedNotificationFallbackToast()
      }
    })
    .catch((err) => {
      onResult?.(null)
      console.warn('Failed to dispatch notification:', err)
    })
}

/** The sound preferences one delivery reads, defaulted the way the dispatch path always has. */
export function readAgentAttentionNotificationSound(settings: {
  notifications?: { customSoundId?: string; customSoundVolume?: number | null } | undefined
}): AgentAttentionNotificationSound {
  return {
    customSoundId: settings.notifications?.customSoundId ?? 'system',
    customSoundVolume: settings.notifications?.customSoundVolume ?? null
  }
}
