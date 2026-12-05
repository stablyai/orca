import type { DesktopPairingNotification } from '../../../../../shared/remote-runtime/pairing/desktop-pairing-notification'

type DesktopPairingNotificationApi = {
  consumePendingPairingNotifications?: () => Promise<DesktopPairingNotification[]>
  onPairingNotification?: (callback: () => void) => () => void
}

export function subscribeToDesktopPairingNotifications(
  api: DesktopPairingNotificationApi | undefined,
  onNotification: (notification: DesktopPairingNotification) => void
): () => void {
  let active = true
  let draining = false
  let pendingRedrain = false

  const drain = (): void => {
    if (!api?.consumePendingPairingNotifications) {
      return
    }
    if (draining) {
      pendingRedrain = true
      return
    }
    draining = true
    void api
      .consumePendingPairingNotifications()
      .then((notifications) => {
        for (const notification of notifications) {
          onNotification(notification)
        }
      })
      .catch(() => {})
      .finally(() => {
        draining = false
        if (pendingRedrain && active) {
          pendingRedrain = false
          drain()
        }
      })
  }

  const unsubscribe = api?.onPairingNotification?.(() => drain()) ?? (() => {})
  // Pull any notices queued while the desktop renderer was still mounting.
  drain()

  return () => {
    active = false
    unsubscribe()
  }
}
