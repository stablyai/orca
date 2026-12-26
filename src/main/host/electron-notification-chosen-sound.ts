import type { DesktopNotificationSound } from '../runtime/construction/runtime-desktop-surface'
import { NOTIFICATION_PLAY_SOUND_REQUESTED_CHANNEL } from '../../shared/notifications/notification-settings-types'
import { focusedFullWindow } from '../window/app-window-registry'
import { readNotificationAuthorizationStatus } from '../ipc/notifications/notification-authorization-status'

export type ChosenNotificationSound = { silent: boolean; play?: () => void }

const OS_TONE: ChosenNotificationSound = { silent: false }

/**
 * As for agent alerts, macOS mutes the banner and the window plays the chosen sound; a Focus that
 * may silence Orca mutes that sound too. Windows and Linux keep the OS tone for a chosen sound
 * (their per-app and DND muting can't be read); `none` is muted everywhere.
 */
export function resolveChosenNotificationSound(
  sound: DesktopNotificationSound | undefined,
  platform: NodeJS.Platform = process.platform,
  readAuthorization: typeof readNotificationAuthorizationStatus = readNotificationAuthorizationStatus
): ChosenNotificationSound | Promise<ChosenNotificationSound> {
  if (sound?.id === 'none') {
    return { silent: true }
  }
  if (!sound || platform !== 'darwin' || sound.id === 'system') {
    return OS_TONE
  }
  // macOS swallows denied or undecided banners; an unreadable status keeps the banner's own tone.
  return readAuthorization().then(
    (authorization) => (authorization === 'authorized' ? playInTrustedRenderer(sound) : OS_TONE),
    () => OS_TONE
  )
}

function playInTrustedRenderer(sound: DesktopNotificationSound): ChosenNotificationSound {
  const player = focusedFullWindow()?.window.webContents ?? null
  // A loading or crashed window has no listener, so the OS tone stays rather than nothing.
  if (!player || player.isLoading() || player.isCrashed()) {
    return OS_TONE
  }
  return {
    silent: true,
    play: () =>
      player.send(NOTIFICATION_PLAY_SOUND_REQUESTED_CHANNEL, {
        soundId: sound.id,
        volume: sound.volume
      })
  }
}
