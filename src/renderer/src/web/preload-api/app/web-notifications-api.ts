import type { PreloadApi } from '../../../../../preload/api-types'
import { getBrowserPlatform } from '../web-storage'

export function createNotificationsApi(): NonNullable<Partial<PreloadApi>['notifications']> {
  return {
    listPopupDisplays: async () => [],
    onPopupDisplaysChanged: () => () => {},
    getDesktopAwayState: async () => undefined,
    dispatch: () => Promise.resolve({ delivered: false, reason: 'not-supported' }),
    acknowledgeAttention: () => Promise.resolve({ dismissed: 0 }),
    dismiss: () => Promise.resolve({ dismissed: 0 }),
    // The browser client relays nothing to phones, so there is nothing to settle.
    settleStructuredPrompts: () => Promise.resolve(),
    structuredChatClosed: () => Promise.resolve(),
    openSystemSettings: () => Promise.resolve(),
    getPermissionStatus: () =>
      Promise.resolve({ supported: false, platform: getBrowserPlatform(), requested: false }),
    probeDelivery: () => Promise.resolve({ state: 'unsupported' as const, authoritative: false }),
    playSound: () => Promise.resolve({ played: false, reason: 'missing-path' }),
    // The browser client's host never shows a native banner, so nothing asks it to play a sound.
    onPlayRequested: () => () => {}
  }
}
