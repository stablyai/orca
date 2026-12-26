import { readWebDeviceKeySupport } from '../security/web-device-key-support'
import {
  createIndexedDbWebDeviceKeyStore,
  createMemoryWebDeviceKeyStore,
  type WebDeviceKeyStore
} from '../security/web-device-key-store'
import {
  createWebRuntimeCredentialSource,
  tokenOnlyCredentialSource,
  type WebRuntimeCredentialSource
} from '../security/web-runtime-credential-source'
import type { StoredWebRuntimeEnvironment } from '../../pairing/web-runtime-environment'

let keyStore: WebDeviceKeyStore | null = null
const sources = new Map<string, WebRuntimeCredentialSource>()

function credentialCacheKey(environment: StoredWebRuntimeEnvironment): string {
  const endpoint =
    environment.endpoints.find((entry) => entry.id === environment.preferredEndpointId) ??
    environment.endpoints[0]
  return `${environment.id}\0${environment.pairingRevision ?? environment.createdAt}\0${endpoint?.publicKeyB64}`
}

/** The shared source for this pairing if one was already built; never creates one. */
export function peekWebRuntimeCredential(
  environment: StoredWebRuntimeEnvironment
): WebRuntimeCredentialSource | null {
  return sources.get(credentialCacheKey(environment)) ?? null
}

/** Share credentials across primary/helper sockets; key by pairing revision so re-pair starts fresh. */
export function webRuntimeCredentialFor(
  environment: StoredWebRuntimeEnvironment,
  callbacks: {
    forgetStoredToken: (deviceId: string) => void
    forgetPairing: () => void
  },
  options?: { cache?: boolean }
): WebRuntimeCredentialSource {
  const endpoint =
    environment.endpoints.find((entry) => entry.id === environment.preferredEndpointId) ??
    environment.endpoints[0]
  const cacheKey = credentialCacheKey(environment)
  const cache = options?.cache !== false
  const existing = cache ? sources.get(cacheKey) : undefined
  if (existing) {
    return existing
  }
  if (!endpoint) {
    throw new Error('No runtime endpoint is stored for this web client.')
  }
  const support = readWebDeviceKeySupport()
  if (!support || support === 'token-insecure-origin') {
    // Why: plain http never holds a device key, so the token is its only way onto v2.
    return tokenOnlyCredentialSource(endpoint.deviceToken, {
      tryV2Token: support === 'token-insecure-origin'
    })
  }
  // Why persistent-only: session keys live in memory, so IndexedDB and its persist() prompt would guard nothing.
  keyStore ??=
    support === 'persistent' && typeof indexedDB !== 'undefined'
      ? createIndexedDbWebDeviceKeyStore(indexedDB)
      : createMemoryWebDeviceKeyStore()
  const source = createWebRuntimeCredentialSource({
    environment: {
      environmentId: environment.id,
      hostPublicKeyB64: endpoint.publicKeyB64,
      deviceToken: endpoint.deviceToken,
      pairingRevision: environment.pairingRevision ?? environment.createdAt,
      storage: environment.sessionOnly ? 'session' : 'persisted'
    },
    support,
    store: keyStore,
    subtle: typeof crypto === 'undefined' ? null : crypto.subtle,
    ...callbacks
  })
  if (cache) {
    sources.set(cacheKey, source)
  }
  return source
}
