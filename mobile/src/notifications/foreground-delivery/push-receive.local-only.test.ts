import { beforeEach, expect, it, vi } from 'vitest'
import { createInMemoryAsyncStorage } from '../../test-support/in-memory-async-storage'

const HOST_KEY = btoa(String.fromCharCode(...new Uint8Array(32).fill(7)))

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: createInMemoryAsyncStorage()
}))
vi.mock('react-native', () => ({
  AppState: { currentState: 'active', addEventListener: () => ({ remove: () => {} }) },
  Platform: { OS: 'android' }
}))
vi.mock('../../host-catalog/host-store', () => ({
  loadHostCatalog: async () => [{ id: 'host-1', publicKeyB64: HOST_KEY }]
}))
vi.mock('../dismissal/push-tray-dismissal', () => ({
  dismissPresentedPushNotification: async () => {}
}))
vi.mock('../dismissal/push-dismissal-watermarks', () => ({ wasPushDismissed: async () => false }))

type PushReceiveModule = typeof import('./push-receive')
type PreferencesModule = typeof import('../delivery-policy/notification-delivery-preferences')

let receive: PushReceiveModule
let preferences: PreferencesModule

beforeEach(async () => {
  vi.resetModules()
  receive = await import('./push-receive')
  preferences = await import('../delivery-policy/notification-delivery-preferences')
  const { deriveHostFingerprint } = await import('../payload-identity/push-host-fingerprint')
  hostFingerprint = deriveHostFingerprint(HOST_KEY) ?? ''
  await (await import('../../storage/preferences')).savePushNotificationsEnabled(true)
  await preferences.saveNotificationDeliveryPreferences(preferences.DEFAULT_NOTIFICATION_DELIVERY)
})

let hostFingerprint = ''
let seq = 0

function gatewayAlert() {
  seq += 1
  return {
    request: {
      trigger: { type: 'push' },
      content: {
        title: 'Build finished',
        body: 'All done',
        data: {
          kind: 'alert',
          hostFingerprint,
          notificationEpoch: 'epoch-1',
          notificationSeq: seq,
          source: 'terminal-bell'
        }
      }
    }
  }
}

it('hides gateway alerts in local-only mode while a host registration is still live', async () => {
  await preferences.saveNotificationDeliveryPreferences({
    ...preferences.DEFAULT_NOTIFICATION_DELIVERY,
    localOnly: true
  })
  expect(await receive.foregroundNotificationBehavior(gatewayAlert())).toMatchObject({
    shouldShowBanner: false,
    shouldShowList: false
  })
})

it('shows the same gateway alert when local-only is off', async () => {
  expect(await receive.foregroundNotificationBehavior(gatewayAlert())).toMatchObject({
    shouldShowBanner: true,
    shouldShowList: true
  })
})
