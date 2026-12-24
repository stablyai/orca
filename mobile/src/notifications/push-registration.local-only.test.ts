import { beforeEach, expect, it, vi } from 'vitest'
import { createInMemoryAsyncStorage } from '../test-support/in-memory-async-storage'
import { NOTIFICATIONS_REMOTE_PUSH_RUNTIME_CAPABILITY } from '../../../src/shared/remote-runtime/protocol/mobile-runtime-capabilities'
import type { UnvalidatedRpcRequestPort } from '../transport/rpc/unvalidated-rpc-request-port'

const rpc = vi.hoisted(() => ({
  sendRegister: vi.fn(async () => true),
  sendUnregister: vi.fn(async () => true)
}))

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: createInMemoryAsyncStorage()
}))
vi.mock('react-native', () => ({
  AppState: { currentState: 'active', addEventListener: () => ({ remove: () => {} }) },
  Platform: { OS: 'android' }
}))
vi.mock('./foreground-delivery/desktop-notification-channel', () => ({
  ensureDesktopNotificationChannel: async () => {}
}))
vi.mock('./push-registration/app-icon-badge', () => ({ clearAppIconBadge: () => {} }))
vi.mock('./push-registration/push-token', () => ({
  getDevicePushToken: async () => ({ platform: 'android', token: 'fcm-token' }),
  addPushTokenListener: () => () => {}
}))
vi.mock('./push-registration/mobile-push-registration-operations', () => rpc)
vi.mock('../transport/connection/runtime-capability-probe', () => ({
  startRuntimeCapabilityProbe: (_client: unknown, onCapabilities: (c: string[]) => void) => {
    queueMicrotask(() => onCapabilities([NOTIFICATIONS_REMOTE_PUSH_RUNTIME_CAPABILITY]))
    return () => {}
  }
}))

type PushRegistrationModule = typeof import('./push-registration')
type PreferencesModule = typeof import('./delivery-policy/notification-delivery-preferences')
type StorageModule = typeof import('../storage/preferences')

let registration: PushRegistrationModule
let preferences: PreferencesModule
let storage: StorageModule

function fakeClient(): UnvalidatedRpcRequestPort {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RPC operations are mocked, so the client is only an identity.
  return {} as UnvalidatedRpcRequestPort
}

async function setLocalOnly(localOnly: boolean): Promise<void> {
  const current = await preferences.loadNotificationDeliveryPreferences()
  await registration.setNotificationDeliveryPreferences({ ...current, localOnly })
}

beforeEach(async () => {
  const AsyncStorage = (await import('@react-native-async-storage/async-storage')).default
  for (const key of [
    'orca:pushServiceNotificationsEnabled',
    'orca:notificationDeliveryPreferences',
    'orca:remotePushHostRegistrations'
  ]) {
    await AsyncStorage.removeItem(key)
  }
  vi.resetModules()
  rpc.sendRegister.mockClear()
  rpc.sendUnregister.mockClear()
  registration = await import('./push-registration')
  preferences = await import('./delivery-policy/notification-delivery-preferences')
  storage = await import('../storage/preferences')
})

it('keeps notifications on but never registers a host for remote push in local-only mode', async () => {
  await setLocalOnly(true)
  await registration.setRemotePushEnabled(true)

  registration.attachPushRegistration('host-1', fakeClient())

  await vi.waitFor(() => expect(rpc.sendUnregister).toHaveBeenCalled())
  expect(rpc.sendRegister).not.toHaveBeenCalled()
  expect(await storage.loadPushNotificationsEnabled()).toBe(true)
  expect((await storage.loadRemotePushHostRegistrations()).registeredHostIds).toEqual([])
})

it('retires an offline host registration when local-only turns on, and restores it when it turns off', async () => {
  await registration.setRemotePushEnabled(true)
  const detach = registration.attachPushRegistration('host-1', fakeClient())
  await vi.waitFor(async () =>
    expect((await storage.loadRemotePushHostRegistrations()).registeredHostIds).toEqual(['host-1'])
  )
  detach()

  await setLocalOnly(true)
  expect((await storage.loadRemotePushHostRegistrations()).pendingUnregisterHostIds).toEqual([
    'host-1'
  ])

  rpc.sendRegister.mockClear()
  const client = fakeClient()
  registration.attachPushRegistration('host-1', client)
  await vi.waitFor(async () =>
    expect(await storage.loadRemotePushHostRegistrations()).toEqual({
      registeredHostIds: [],
      pendingUnregisterHostIds: []
    })
  )
  // The live fallback and the display test wait on this answer, so the retired host is still probed.
  await expect(
    registration.getHostPushSupportCompletion('host-1', client)?.completed
  ).resolves.toBe(true)
  expect(rpc.sendRegister).not.toHaveBeenCalled()

  await setLocalOnly(false)
  await vi.waitFor(async () =>
    expect((await storage.loadRemotePushHostRegistrations()).registeredHostIds).toEqual(['host-1'])
  )
})

it('leaves local-only off when queueing the host unregisters fails', async () => {
  await registration.setRemotePushEnabled(true)
  const AsyncStorage = (await import('@react-native-async-storage/async-storage')).default
  const setItem = AsyncStorage.setItem
  vi.spyOn(AsyncStorage, 'setItem').mockImplementation(async (key, value) => {
    if (key === 'orca:remotePushHostRegistrations') {
      throw new Error('disk full')
    }
    await setItem(key, value)
  })
  try {
    await expect(setLocalOnly(true)).rejects.toThrow('disk full')
  } finally {
    vi.mocked(AsyncStorage.setItem).mockRestore()
  }
  expect((await preferences.loadNotificationDeliveryPreferences()).localOnly).toBe(false)
})

it('keeps offline hosts queued for unregister when turning local-only off fails to save', async () => {
  await registration.setRemotePushEnabled(true)
  const detach = registration.attachPushRegistration('host-1', fakeClient())
  await vi.waitFor(async () =>
    expect((await storage.loadRemotePushHostRegistrations()).registeredHostIds).toEqual(['host-1'])
  )
  detach()
  await setLocalOnly(true)
  const AsyncStorage = (await import('@react-native-async-storage/async-storage')).default
  const setItem = AsyncStorage.setItem
  vi.spyOn(AsyncStorage, 'setItem').mockImplementation(async (key, value) => {
    if (key === 'orca:notificationDeliveryPreferences') {
      throw new Error('disk full')
    }
    await setItem(key, value)
  })
  try {
    await expect(setLocalOnly(false)).rejects.toThrow('disk full')
  } finally {
    vi.mocked(AsyncStorage.setItem).mockRestore()
  }
  expect((await storage.loadRemotePushHostRegistrations()).pendingUnregisterHostIds).toEqual([
    'host-1'
  ])
})

it('does not register a host while the saved delivery mode cannot be read', async () => {
  await setLocalOnly(true)
  await registration.setRemotePushEnabled(true)
  const AsyncStorage = (await import('@react-native-async-storage/async-storage')).default
  const getItem = AsyncStorage.getItem
  vi.spyOn(AsyncStorage, 'getItem').mockImplementation(async (key) => {
    if (key === 'orca:notificationDeliveryPreferences') {
      throw new Error('storage unavailable')
    }
    return getItem(key)
  })
  try {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    registration.attachPushRegistration('host-1', fakeClient())
    // The reconcile after the probe either registers or gives up and retries later.
    await vi.waitFor(() =>
      expect(rpc.sendRegister.mock.calls.length + warn.mock.calls.length).toBeGreaterThan(0)
    )
    expect(rpc.sendRegister).not.toHaveBeenCalled()
    warn.mockRestore()
  } finally {
    vi.mocked(AsyncStorage.getItem).mockRestore()
  }
})

it('does not overwrite saved host registrations after a failed first read', async () => {
  const AsyncStorage = (await import('@react-native-async-storage/async-storage')).default
  await AsyncStorage.setItem(
    'orca:remotePushHostRegistrations',
    JSON.stringify({ registeredHostIds: ['offline-host'], pendingUnregisterHostIds: [] })
  )
  await registration.setRemotePushEnabled(true).catch(() => {})
  const getItem = AsyncStorage.getItem
  let failed = false
  const failOnce = vi.spyOn(AsyncStorage, 'getItem').mockImplementation(async (key) => {
    if (key === 'orca:remotePushHostRegistrations' && !failed) {
      failed = true
      throw new Error('storage unavailable')
    }
    return getItem(key)
  })
  vi.resetModules()
  registration = await import('./push-registration')
  preferences = await import('./delivery-policy/notification-delivery-preferences')
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    registration.attachPushRegistration('host-1', fakeClient())
    await vi.waitFor(() => expect(failed).toBe(true))
    await setLocalOnly(true).catch(() => {})
    await setLocalOnly(true)
  } finally {
    failOnce.mockRestore()
    warn.mockRestore()
  }
  expect((await storage.loadRemotePushHostRegistrations()).pendingUnregisterHostIds).toContain(
    'offline-host'
  )
})

it('keeps turning local-only off saved when only the registration write fails afterwards', async () => {
  await registration.setRemotePushEnabled(true)
  const detach = registration.attachPushRegistration('host-1', fakeClient())
  await vi.waitFor(async () =>
    expect((await storage.loadRemotePushHostRegistrations()).registeredHostIds).toEqual(['host-1'])
  )
  detach()
  await setLocalOnly(true)
  const AsyncStorage = (await import('@react-native-async-storage/async-storage')).default
  const setItem = AsyncStorage.setItem
  vi.spyOn(AsyncStorage, 'setItem').mockImplementation(async (key, value) => {
    if (key === 'orca:remotePushHostRegistrations') {
      throw new Error('disk full')
    }
    await setItem(key, value)
  })
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    // The mode is committed, so the caller must not report it as unsaved.
    await expect(setLocalOnly(false)).resolves.toBeUndefined()
  } finally {
    vi.mocked(AsyncStorage.setItem).mockRestore()
    warn.mockRestore()
  }
  expect((await preferences.loadNotificationDeliveryPreferences()).localOnly).toBe(false)
})

it('enables notifications when the delivery mode cannot be read, without registering', async () => {
  await setLocalOnly(true)
  const AsyncStorage = (await import('@react-native-async-storage/async-storage')).default
  const getItem = AsyncStorage.getItem
  vi.spyOn(AsyncStorage, 'getItem').mockImplementation(async (key) => {
    if (key === 'orca:notificationDeliveryPreferences') {
      throw new Error('storage unavailable')
    }
    return getItem(key)
  })
  try {
    await expect(registration.setRemotePushEnabled(true)).resolves.toBeUndefined()
  } finally {
    vi.mocked(AsyncStorage.getItem).mockRestore()
  }
  expect(await storage.loadPushNotificationsEnabled()).toBe(true)
  expect(rpc.sendRegister).not.toHaveBeenCalled()
})

async function failStorageRead(key: string): Promise<() => void> {
  const AsyncStorage = (await import('@react-native-async-storage/async-storage')).default
  const getItem = AsyncStorage.getItem
  const spy = vi.spyOn(AsyncStorage, 'getItem').mockImplementation(async (k) => {
    if (k === key) {
      throw new Error('storage unavailable')
    }
    return getItem(k)
  })
  return () => spy.mockRestore()
}

it('saves the master switch even when the registration records cannot be read', async () => {
  const restore = await failStorageRead('orca:remotePushHostRegistrations')
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    await expect(registration.setRemotePushEnabled(true)).resolves.toBeUndefined()
  } finally {
    restore()
    warn.mockRestore()
  }
  expect(await storage.loadPushNotificationsEnabled()).toBe(true)
})

it('still answers the push-support probe while the registration records cannot be read', async () => {
  await registration.setRemotePushEnabled(true)
  vi.resetModules()
  registration = await import('./push-registration')
  const restore = await failStorageRead('orca:remotePushHostRegistrations')
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    registration.attachPushRegistration('host-1', fakeClient())
    await vi.waitFor(() => expect(registration.getHostPushSupported('host-1')).toBe(true))
    await vi.waitFor(() => expect(warn).toHaveBeenCalled())
    expect(rpc.sendRegister).not.toHaveBeenCalled()
  } finally {
    restore()
    warn.mockRestore()
  }
})

it('queues offline hosts for unregister when turning push off with an unreadable delivery mode', async () => {
  await registration.setRemotePushEnabled(true)
  const detach = registration.attachPushRegistration('host-1', fakeClient())
  await vi.waitFor(async () =>
    expect((await storage.loadRemotePushHostRegistrations()).registeredHostIds).toEqual(['host-1'])
  )
  detach()
  const restore = await failStorageRead('orca:notificationDeliveryPreferences')
  try {
    await registration.setRemotePushEnabled(false)
  } finally {
    restore()
  }
  expect((await storage.loadRemotePushHostRegistrations()).pendingUnregisterHostIds).toEqual([
    'host-1'
  ])
})

it('reads stored delivery preferences from before local-only as push delivery', async () => {
  const AsyncStorage = (await import('@react-native-async-storage/async-storage')).default
  await AsyncStorage.setItem(
    'orca:notificationDeliveryPreferences',
    JSON.stringify({ onlyWhenDesktopAway: false, sound: false })
  )
  expect(await preferences.loadNotificationDeliveryPreferences()).toMatchObject({
    onlyWhenDesktopAway: false,
    sound: false,
    localOnly: false
  })
})
