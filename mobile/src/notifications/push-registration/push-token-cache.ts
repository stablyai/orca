import { ensureDesktopNotificationChannel } from '../foreground-delivery/desktop-notification-channel'
import { getDevicePushToken, type MobilePushToken } from './push-token'

let tokenPromise: Promise<MobilePushToken | null> | null = null

// A missing token is retried: APNs registration may still be in flight.
export async function currentPushToken(): Promise<MobilePushToken | null> {
  await ensureDesktopNotificationChannel()
  if (!tokenPromise) {
    const pending: Promise<MobilePushToken | null> = getDevicePushToken().then((token) => {
      if (!token && tokenPromise === pending) {
        tokenPromise = null
      }
      return token
    })
    tokenPromise = pending
  }
  return tokenPromise
}

// Provider token rollover replaces the cached token.
export function replaceCachedPushToken(token: MobilePushToken | null): void {
  tokenPromise = Promise.resolve(token)
}
