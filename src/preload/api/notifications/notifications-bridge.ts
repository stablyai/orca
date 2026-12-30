import { ipcRenderer } from 'electron'
import { subscribeToIpc } from '../subscribe-to-ipc'
import {
  NOTIFICATION_PLAY_SOUND_REQUESTED_CHANNEL,
  POPUP_DISPLAYS_CHANGED_CHANNEL
} from '#shared/notifications/notification-channels'
import type {
  NotificationAttentionAcknowledgement,
  NotificationDispatchRequest,
  NotificationDeliveryProbeResult,
  NotificationDismissResult,
  NotificationDispatchResult,
  NotificationPermissionStatusResult,
  NotificationSoundDataResult,
  NotificationSoundPathResult,
  NotificationSoundResult,
  StructuredNotificationRead
} from '../../../shared/notifications/notification-settings-types'
import type { AgentSessionExecutionLocation } from '../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentJournalCursor } from '../../../shared/agent-session/journal/agent-session-journal-identity'
import type { PreloadApi } from '../../api-types'

// Reuse sound data to avoid reading large files for every notification.
let cachedNotificationSound: {
  path: string
  revision?: string
  blobUrl: string
  audio: HTMLAudioElement
} | null = null
function disposeCachedNotificationSound(): void {
  if (cachedNotificationSound) {
    cachedNotificationSound.audio.pause()
    cachedNotificationSound.audio.src = ''
    URL.revokeObjectURL(cachedNotificationSound.blobUrl)
    cachedNotificationSound = null
  }
}

export const notificationsApi = {
  listPopupDisplays: () => ipcRenderer.invoke('notifications:listPopupDisplays'),
  onPopupDisplaysChanged: (callback) =>
    subscribeToIpc(POPUP_DISPLAYS_CHANGED_CHANNEL, () => callback()),
  getDesktopAwayState: (): Promise<boolean | undefined> =>
    ipcRenderer.invoke('notifications:getDesktopAwayState'),
  dispatch: (args: Record<string, unknown>): Promise<NotificationDispatchResult> =>
    ipcRenderer.invoke('notifications:dispatch', args),
  acknowledgeAttention: (
    acknowledgement: NotificationAttentionAcknowledgement,
    executionHost?: NotificationDispatchRequest['executionHost']
  ): Promise<NotificationDismissResult> =>
    ipcRenderer.invoke('notifications:acknowledgeAttention', acknowledgement, executionHost),
  dismiss: (
    ids: string[],
    paneKeys?: string[],
    reads?: StructuredNotificationRead[]
  ): Promise<NotificationDismissResult> =>
    reads === undefined
      ? ipcRenderer.invoke('notifications:dismiss', ids, paneKeys)
      : ipcRenderer.invoke('notifications:dismiss', ids, paneKeys, reads),
  settleStructuredPrompts: (
    scope: AgentSessionExecutionLocation,
    sessionId: string,
    executionHost?: NotificationDispatchRequest['executionHost'],
    journalCursor?: AgentJournalCursor
  ): Promise<void> =>
    ipcRenderer.invoke(
      'notifications:settleStructuredPrompts',
      scope,
      sessionId,
      executionHost,
      journalCursor
    ),
  structuredChatClosed: (paneKey: string): Promise<void> =>
    ipcRenderer.invoke('notifications:structuredChatClosed', paneKey),
  openSystemSettings: (): Promise<void> => ipcRenderer.invoke('notifications:openSystemSettings'),
  getPermissionStatus: (): Promise<NotificationPermissionStatusResult> =>
    ipcRenderer.invoke('notifications:getPermissionStatus'),
  probeDelivery: (args?: { force?: boolean }): Promise<NotificationDeliveryProbeResult> =>
    ipcRenderer.invoke('notifications:probeDelivery', args),
  onPlayRequested: (callback: (soundId: string, volume: number) => void): (() => void) => {
    const listener = (_event: unknown, input?: { soundId?: unknown; volume?: unknown }): void => {
      if (typeof input?.soundId === 'string' && typeof input.volume === 'number') {
        callback(input.soundId, input.volume)
      }
    }
    return subscribeToIpc(NOTIFICATION_PLAY_SOUND_REQUESTED_CHANNEL, listener)
  },
  playSound: async (options?: {
    force?: boolean
    volume?: number
  }): Promise<NotificationSoundResult> => {
    try {
      const resolved: NotificationSoundPathResult = await ipcRenderer.invoke(
        'notifications:resolveSoundPath',
        { force: options?.force === true }
      )
      if (!resolved.ok) {
        // System Focus suppression is transient; keep the decoded sound for later plays.
        if (resolved.reason !== 'focus-active' && cachedNotificationSound) {
          disposeCachedNotificationSound()
        }
        return { played: false, reason: resolved.reason }
      }

      let entry = cachedNotificationSound
      if (
        !entry ||
        entry.path !== resolved.path ||
        (resolved.revision !== undefined && entry.revision !== resolved.revision)
      ) {
        const sound = (await ipcRenderer.invoke(
          'notifications:loadSound'
        )) as NotificationSoundDataResult
        // Another playSound may have populated the cache during this load.
        const latestEntry = cachedNotificationSound
        if (!sound.ok) {
          // An unreadable file keeps playing its cached sound.
          if (sound.reason !== 'read-failed' || latestEntry?.path !== resolved.path) {
            disposeCachedNotificationSound()
            return { played: false, reason: sound.reason }
          }
          entry = latestEntry
        } else if (latestEntry?.path === sound.path && latestEntry.revision === sound.revision) {
          entry = latestEntry
        } else {
          const arrayBuffer = new ArrayBuffer(sound.data.byteLength)
          new Uint8Array(arrayBuffer).set(sound.data)
          const blob = new Blob([arrayBuffer], { type: sound.mimeType })
          disposeCachedNotificationSound()
          const blobUrl = URL.createObjectURL(blob)
          entry = {
            path: sound.path,
            revision: sound.revision,
            blobUrl,
            audio: new Audio(blobUrl)
          }
          cachedNotificationSound = entry
        }
      }

      const audio = entry.audio
      // Replay from the start so bursts do not stack copies.
      audio.currentTime = 0
      if (typeof options?.volume === 'number' && Number.isFinite(options.volume)) {
        audio.volume = Math.min(1, Math.max(0, options.volume / 100))
      }
      try {
        await audio.play()
      } catch {
        // A newer play that replaced this sound also rejects its pending playback.
        const reason = cachedNotificationSound === entry ? 'playback-failed' : 'deduped'
        return { played: false, reason }
      }
      return { played: true }
    } catch {
      return { played: false, reason: 'playback-failed' }
    }
  }
} satisfies PreloadApi['notifications']
