import { afterEach, beforeEach, it, expect, vi } from 'vitest'
import {
  clearStoredWebRuntimeEnvironment,
  saveStoredWebRuntimeEnvironment as save,
  readStoredWebRuntimeEnvironment as read,
  updateStoredEnvironmentRuntimeId as update,
  replaceStoredTokenWithDeviceKey as migrated,
  readStoredLinkExchange as exchange,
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
      removeItem: (key: string) => map.delete(key),
      key: (index: number) => Array.from(map.keys())[index] ?? null,
      get length() {
        return map.size
      }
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

// The host already retired the link, so signing in with it again would lock this browser out.
it('keeps the token traded for a link whatever is saved for that link afterwards', () => {
  const paired = { ...env('paired'), pairedDeviceId: 'device' }
  save(paired)
  exchanged(paired, { deviceToken: 'own', accepted: true })
  exchanged(paired, { deviceToken: 'late proposal' })
  update(paired, 'late')
  // A second tab that opened the same link saves it again under a newer revision.
  save({ ...paired, pairingRevision: 2 })
  expect(read()?.endpoints[0]?.deviceToken).toBe('own')
  expect(exchange(paired)).toEqual({ deviceToken: 'own', accepted: true })
})

it('does not resurrect a forgotten pairing on a late reply', () => {
  const old = env('old')
  save(old)
  clearStoredWebRuntimeEnvironment()
  update(old, 'late')
  expect(read()).toBeNull()
})
