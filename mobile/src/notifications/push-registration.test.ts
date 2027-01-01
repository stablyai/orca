import { expect, it, vi } from 'vitest'
import { NOTIFICATIONS_REMOTE_PUSH_RUNTIME_CAPABILITY } from '../../../src/shared/remote-runtime/protocol/mobile-runtime-capabilities'
import {
  loadRemotePushHostRegistrations,
  savePushNotificationsEnabled,
  saveRemotePushHostRegistrations
} from '../storage/preferences'
import { attachPushRegistration, getHostPushSupportCompletion } from './push-registration'

const storage = vi.hoisted(() => ({ values: new Map<string, string>(), failConsentRead: false }))

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    async getItem(key: string) {
      if (storage.failConsentRead && key === 'orca:pushServiceNotificationsEnabled') {
        throw new Error('Could not read push preference')
      }
      return storage.values.get(key) ?? null
    },
    async setItem(key: string, value: string) {
      storage.values.set(key, value)
    }
  }
}))
vi.mock('react-native', () => ({ AppState: { currentState: 'background' } }))
vi.mock('./foreground-delivery/desktop-notification-channel', () => ({}))
vi.mock('./push-registration/push-token', () => ({}))
vi.mock('./push-registration/app-icon-badge', () => ({}))

it('keeps an existing push route when the consent read fails', async () => {
  const hostId = 'host-1'
  await savePushNotificationsEnabled(true)
  await saveRemotePushHostRegistrations({
    registeredHostIds: [hostId],
    pendingUnregisterHostIds: []
  })
  let routeActive = true
  const client: Parameters<typeof attachPushRegistration>[1] = {
    async sendRequest(method) {
      if (method === 'notifications.unregisterPush') {
        routeActive = false
      }
      return {
        id: '1',
        ok: true,
        result: { capabilities: [NOTIFICATIONS_REMOTE_PUSH_RUNTIME_CAPABILITY] },
        _meta: { runtimeId: 'r' }
      }
    }
  }

  storage.failConsentRead = true
  const detach = attachPushRegistration(hostId, client)
  try {
    const support = getHostPushSupportCompletion(hostId, client)
    if (!support) {
      throw new Error('Host push reconciliation did not start')
    }
    expect(await support.completed).toBe(true)
    await support.registration.pending
    expect(routeActive).toBe(true)
    expect((await loadRemotePushHostRegistrations()).registeredHostIds).toEqual([hostId])

    storage.failConsentRead = false
    await savePushNotificationsEnabled(false)
    attachPushRegistration(hostId, client)
    await support.registration.pending
    expect(routeActive).toBe(false)
    expect((await loadRemotePushHostRegistrations()).registeredHostIds).toEqual([])
  } finally {
    detach()
  }
})
