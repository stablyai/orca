import { beforeEach, expect, it, vi } from 'vitest'
import { createInMemoryAsyncStorage } from '../test-support/in-memory-async-storage'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'

const HOST_KEY = btoa(String.fromCharCode(...new Uint8Array(32).fill(7)))

const shown = vi.hoisted(() => [] as unknown[])
const support = vi.hoisted(() => ({
  completed: new Promise<boolean | null>(() => {}),
  signal: new AbortController().signal
}))

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: createInMemoryAsyncStorage()
}))
vi.mock('react-native', () => ({ Platform: { OS: 'android' } }))
// The host supports remote push and this phone has a token, so only local-only may use the live stream.
vi.mock('./push-registration', () => ({
  getHostPushSupported: () => true,
  getHostPushSupportCompletion: () => support
}))
vi.mock('./push-registration/push-fallback', () => ({ waitForPushFallback: async () => null }))
vi.mock('../host-catalog/host-store', () => ({
  loadHostCatalog: async () => [{ id: 'host-1', publicKeyB64: HOST_KEY }]
}))
vi.mock('./dismissal/push-dismissal-reconciliation', () => ({
  requestNotificationCatchup: async () => {}
}))
vi.mock('./dismissal/push-socket-dismissal', () => ({
  dismissHostPushNotification: async () => {}
}))
vi.mock('./foreground-delivery/desktop-notification-channel', () => ({
  DESKTOP_NOTIFICATION_CHANNEL_ID: 'desktop',
  ensureDesktopNotificationChannel: async () => {}
}))
vi.mock('./foreground-delivery/android-foreground-push', () => ({
  presentForegroundPush: async (
    _identifier: string,
    content: unknown,
    prepare: () => Promise<boolean>,
    isCurrent: () => boolean
  ) => {
    if ((await prepare()) && isCurrent()) {
      shown.push(content)
    }
  }
}))

type PreferencesModule = typeof import('./delivery-policy/notification-delivery-preferences')
type MobileNotificationsModule = typeof import('./mobile-notifications')

let preferences: PreferencesModule
let notifications: MobileNotificationsModule

function emitNotification(): void {
  let listener: ((data: unknown) => void) | undefined
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stream under test only calls subscribe.
  const client = {
    subscribe: (_method: string, _params: unknown, onData: (data: unknown) => void) => {
      listener = onData
      return () => {}
    }
  } as unknown as RpcClient
  notifications.subscribeToDesktopNotifications(client, 'host-1')
  listener?.({
    type: 'notification',
    source: 'terminal-bell',
    title: 'Build finished',
    body: 'All done',
    desktopAway: true,
    notificationEpoch: 'epoch-1',
    notificationSeq: 1
  })
}

async function saveLocalOnly(localOnly: boolean): Promise<void> {
  await preferences.saveNotificationDeliveryPreferences({
    ...preferences.DEFAULT_NOTIFICATION_DELIVERY,
    localOnly
  })
}

beforeEach(async () => {
  vi.resetModules()
  shown.length = 0
  preferences = await import('./delivery-policy/notification-delivery-preferences')
  notifications = await import('./mobile-notifications')
})

it('presents live notifications from a push-capable host in local-only mode', async () => {
  await saveLocalOnly(true)
  emitNotification()
  await vi.waitFor(() => expect(shown).toHaveLength(1))
  expect(shown[0]).toMatchObject({ title: 'Build finished', body: 'All done' })
})

it('leaves live notifications to remote push when local-only is off', async () => {
  await saveLocalOnly(false)
  emitNotification()
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(shown).toHaveLength(0)
})
