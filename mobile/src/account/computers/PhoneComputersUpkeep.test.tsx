import { act, create } from 'react-test-renderer'
import { beforeEach, expect, it, vi } from 'vitest'
import { NOTIFICATIONS_REMOTE_PUSH_RUNTIME_CAPABILITY as PUSH } from '#shared/remote-runtime/protocol/mobile-runtime-capabilities'
import type { attachPushRegistration } from '../../notifications/push-registration'
import { PhoneComputersUpkeep } from './PhoneComputersUpkeep'

// The real removal and the real notification code, on a computer that was opened by sign-in.

const phone = vi.hoisted(() => ({
  remove: async (_hostId: string): Promise<void> => {},
  detach: () => {},
  storageWorks: true,
  heard: new Array<string>(),
  page: 'host-1',
  left: 0
}))
const nothing = vi.hoisted(() => () => ({}))

vi.mock('react-native', () => ({
  Platform: { OS: 'ios' },
  AppState: { currentState: 'active', addEventListener: () => ({ remove: () => {} }) }
}))
vi.mock('expo-router', () => ({
  useRouter: () => ({ dismissTo: () => void (phone.left += 1) }),
  useGlobalSearchParams: () => ({ hostId: phone.page })
}))
vi.mock('../sign-in-service-url', () => ({ computersServiceUrl: 'https://computers.example.com' }))
vi.mock('./phone-computers', () => ({
  phoneComputers: {
    start: (remove: typeof phone.remove) => ((phone.remove = remove), () => {}),
    connectByItself: () => () => {}
  }
}))
vi.mock('@tanstack/react-query', () => ({ useQueryClient: () => ({}) }))
vi.mock('../../transport/connection/host-client-hooks', () => ({
  useRefreshHostClient: () => () => {},
  useForgetHostClient: () => () => {
    phone.detach()
    phone.heard.push('closed')
  }
}))
vi.mock('../../host-catalog/host-store', () => ({
  removeHost: async () => {
    if (!phone.storageWorks) {
      throw new Error('storage is full')
    }
  }
}))
vi.mock('../../storage/preferences', () => ({
  readPushNotificationsPreference: async () => ({ loaded: true, value: true }),
  loadRemotePushHostRegistrations: async () => ({ registered: ['host-1'], pending: [] }),
  saveRemotePushHostRegistrations: async () => {}
}))
vi.mock('../../notifications/delivery-policy/notification-delivery-preferences', () => ({
  loadNotificationDeliveryPreferences: async () => ({}),
  notificationPreferencesFilter: () => ({})
}))
vi.mock('../../notifications/push-registration/push-token', () => ({
  addPushTokenListener: () => () => {},
  getDevicePushToken: async () => null
}))
vi.mock('../../notifications/push-registration/app-icon-badge', nothing)
vi.mock('../../notifications/foreground-delivery/desktop-notification-channel', nothing)
vi.mock('../../diagnostics/connection/persisted-connection-log-store', () => ({
  discardConnectionLogs: async () => {}
}))
vi.mock('../../device-store/device-store', () => ({ wipeHostStore: async () => {} }))
vi.mock('../../mobile-web-shell/generations/removed-host-shell-cache', () => ({
  deleteHostPageCache: async () => {},
  forgetHostUpdateFailures: async () => {}
}))
vi.mock('../../mobile-web-shell/page-storage/removed-host-page-storage', () => ({
  forgetHostPageStorage: async () => {}
}))
vi.mock('../../host-descriptors/host-app-version-store', () => ({
  forgetHostAppVersion: async () => {}
}))
vi.mock('../../transport/connection/host-path-memory', () => ({ forgetHostPath: async () => {} }))
vi.mock('../../query/native-query-persistence', () => ({ forgetNativeHostQueries: () => {} }))
vi.mock('../../bots/hosts/kept-server-bot-listings', () => ({ forgetKeptBots: () => {} }))
vi.mock('../../bots/avatars/bot-avatar-uploads', () => ({ forgetBotAvatarClients: () => {} }))
vi.mock('../../host-screen/identity/updates/host-agent-cli-updates', () => ({
  forgetHostAgentCliUpdates: () => {}
}))
vi.mock('../../host-screen/identity/updates/host-orca-update', () => ({
  forgetHostOrcaUpdate: () => {}
}))
vi.mock('../../host-screen/identity/updates/host-managed-server-update', () => ({
  forgetManagedServerUpdates: () => {}
}))
vi.mock('../../host-screen/identity/updates/host-orca-update-transport', nothing)
vi.mock('../../host-descriptors/host-descriptor-store', () => ({ forgetHostDescriptor: () => {} }))
vi.mock('../../host-descriptors/direct-pairing-installations', () => ({
  forgetHostInstallation: () => {}
}))

beforeEach(async () => {
  Object.assign(phone, { storageWorks: true, heard: [], left: 0 })
  const push = await import('../../notifications/push-registration')
  const client: Parameters<typeof attachPushRegistration>[1] = {
    sendRequest: async (method) => {
      phone.heard.push(method)
      return { id: '1', ok: true, result: { capabilities: [PUSH] }, _meta: { runtimeId: 'r' } }
    }
  }
  phone.detach = push.attachPushRegistration('host-1', client)
  act(() => void create(<PhoneComputersUpkeep />))
})

it('tells the computer to stop its notifications before the connection closes', async () => {
  await phone.remove('host-1')
  const stop = phone.heard.indexOf('notifications.unregisterPush')
  expect(stop).toBeGreaterThan(-1)
  expect(phone.heard.indexOf('closed')).toBeGreaterThan(stop)
})

it('closes the connection even when the computer can’t be removed', async () => {
  phone.storageWorks = false
  await expect(phone.remove('host-1')).rejects.toThrow('storage is full')
  expect(phone.heard).toContain('closed')
})

it('leaves the page of a computer that goes, and no other', async () => {
  await phone.remove('host-2')
  expect(phone.left).toBe(0)
  await phone.remove('host-1')
  expect(phone.left).toBe(1)
})
