// Main shows an owner notice's banner silent for a sound chosen in Settings, then asks here to
// play that sound: only a renderer can turn the chosen sound file into audio.
import { playDesktopNotificationSound } from '@/lib/notifications/desktop-notification-sound'

export function installOwnerNoticeSound(): () => void {
  return window.api.notifications.onPlayRequested((soundId, volume) => {
    void playDesktopNotificationSound(soundId, volume)
  })
}
