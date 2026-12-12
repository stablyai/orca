// @vitest-environment happy-dom

import { afterEach, describe, expect, it } from 'vitest'
import { getEndpointOverride, setEndpointOverride } from './web-runtime-endpoint-overrides'
import {
  getPreferredWebRuntimeConnection,
  type StoredWebRuntimeEnvironment
} from './web-runtime-environment'

function environment(
  endpoint = 'ws://127.0.0.1:6768',
  pairingRevision = 1
): StoredWebRuntimeEnvironment {
  return {
    id: 'env-1',
    name: 'Home',
    createdAt: 1,
    updatedAt: 1,
    pairingRevision,
    lastUsedAt: null,
    runtimeId: null,
    endpoints: [
      {
        id: 'ws-env-1',
        kind: 'websocket',
        label: 'WebSocket',
        endpoint,
        deviceToken: 'token',
        publicKeyB64: 'key'
      }
    ],
    preferredEndpointId: 'ws-env-1'
  }
}

afterEach(() => {
  window.localStorage.clear()
})

describe('web runtime endpoint overrides', () => {
  it('redirects the preferred connection to the overridden endpoint', () => {
    const env = environment()
    setEndpointOverride(env.id, {
      endpoint: 'ws://127.0.0.1:9999',
      pairingRevision: 1,
      forEndpoint: 'ws://127.0.0.1:6768'
    })

    expect(getEndpointOverride(env)?.endpoint).toBe('ws://127.0.0.1:9999')
    expect(getPreferredWebRuntimeConnection(env).endpoint).toBe('ws://127.0.0.1:9999')
  })

  it('drops the override once the stored endpoint it was minted for is gone', () => {
    const env = environment()
    setEndpointOverride(env.id, {
      endpoint: 'ws://127.0.0.1:9999',
      pairingRevision: 1,
      forEndpoint: 'ws://127.0.0.1:6768'
    })

    // A re-pair or server-store merge replacing the dead endpoint must not inherit the redirect.
    const rePaired = environment('ws://127.0.0.1:7000')
    expect(getEndpointOverride(rePaired)).toBeNull()
    expect(getPreferredWebRuntimeConnection(rePaired).endpoint).toBe('ws://127.0.0.1:7000')
  })

  it('drops the override when a re-pair restores the original endpoint URL', () => {
    const env = environment()
    setEndpointOverride(env.id, {
      endpoint: 'ws://127.0.0.1:9999',
      pairingRevision: 1,
      forEndpoint: 'ws://127.0.0.1:6768'
    })

    // Re-pairing the same host keeps the environment id and can bring back the
    // original endpoint URL — only the bumped pairing revision invalidates the redirect.
    const rePaired = environment('ws://127.0.0.1:6768', 2)
    expect(getEndpointOverride(rePaired)).toBeNull()
    expect(getPreferredWebRuntimeConnection(rePaired).endpoint).toBe('ws://127.0.0.1:6768')
  })

  it('keeps the stored endpoint when no override exists', () => {
    expect(getPreferredWebRuntimeConnection(environment()).endpoint).toBe('ws://127.0.0.1:6768')
  })
})
