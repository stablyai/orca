import { afterEach, beforeEach, it, expect, vi } from 'vitest'
import {
  clearStoredWebRuntimeEnvironment,
  saveStoredWebRuntimeEnvironment as save,
  readStoredWebRuntimeEnvironment as read,
  updateStoredEnvironmentRuntimeId as update,
  replaceStoredTokenWithDeviceKey as migrated,
  saveStoredLinkExchange as exchanged,
  type StoredWebRuntimeEnvironment
} from './web-runtime-environment'

function env(id: string): StoredWebRuntimeEnvironment {
  return {
    id,
    name: id,
    createdAt: 1,
    updatedAt: 1,
    lastUsedAt: null,
    runtimeId: null,
    preferredEndpointId: 'ws',
    endpoints: [
      {
        id: 'ws',
        kind: 'websocket',
        label: 'ws',
        endpoint: 'wss://example.invalid',
        deviceToken: 'fixture',
        publicKeyB64: 'fixture'
      }
    ]
  }
}

beforeEach(() => {
  const map = new Map<string, string>()
  vi.stubGlobal('window', {
    localStorage: {
      getItem: (key: string) => map.get(key) ?? null,
      setItem: (key: string, value: string) => map.set(key, value),
      removeItem: (key: string) => map.delete(key)
    }
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

it('does not switch servers when a late runtime reply arrives in an old tab', () => {
  const old = env('old')
  const current = env('current')
  save(old)
  save(current)
  update(old, 'stale')
  expect(read()?.id).toBe('current')
  update(current, 'active')
  expect(read()?.runtimeId).toBe('active')
})

it('keeps the new pairing when the old tab finishes device key migration', () => {
  const old = env('old')
  save(old)
  save(env('current'))
  migrated(old, 'old-device')
  expect(read()?.id).toBe('current')
})

// The host already retired the link, so storing it again would lock this browser out.
it('keeps the token that replaced a link when an old tab saves late', () => {
  const old = env('old')
  save(old)
  exchanged(old, { deviceToken: 'own' })
  exchanged(old, { deviceToken: 'own', accepted: true })
  update(old, 'late')
  expect(read()?.linkExchange).toEqual({ deviceToken: 'own', accepted: true })
  expect(read()?.endpoints[0]?.deviceToken).toBe('own')
})

it('does not resurrect a forgotten pairing on a late reply', () => {
  const old = env('old')
  save(old)
  clearStoredWebRuntimeEnvironment()
  update(old, 'late')
  expect(read()).toBeNull()
})
