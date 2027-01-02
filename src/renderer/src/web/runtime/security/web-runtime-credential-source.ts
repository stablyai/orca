import {
  DEVICE_KEY_EPHEMERAL_RUNTIME_CAPABILITY,
  DEVICE_KEY_RUNTIME_CAPABILITY
} from '#shared/remote-runtime/pairing/device-key-capability'
import {
  createSessionDeviceSigningKey,
  getOrCreatePendingWebDeviceKey,
  webDeviceSigningKey,
  type KeyedWebDeviceKeySupport,
  type WebDeviceSigningKey
} from './web-device-key'
import { webDeviceKeyId, type WebDeviceKeyStore } from './web-device-key-store'
import {
  createWebRuntimeUnauthorizedError,
  WebRuntimeClientError
} from '../client/web-runtime-client-error'

export const MIGRATED_DEVICE_TOKEN_PREFIX = 'migrated:'

/** How the next socket authenticates. */
export type WebRuntimeAuthPlan =
  // With `replacement`, the socket first asks the host to take that token instead of a link's.
  | { kind: 'legacy-token'; deviceToken: string; replacement?: string }
  // A v2 token session whose only job is to register `key`, then reconnect with it.
  | {
      kind: 'migrate'
      deviceToken: string
      key: WebDeviceSigningKey
      ephemeral: boolean
      requiredCapabilities: readonly string[]
    }
  | { kind: 'device-key'; deviceId: string; key: WebDeviceSigningKey }

export type WebRuntimeCredentialSource = {
  /** Only primary sockets allow migration; token-only sources stay synchronous so sockets open in the same task. */
  nextPlan(allowMigration: boolean): WebRuntimeAuthPlan | Promise<WebRuntimeAuthPlan>
  /** The host forked `deviceId` for the plan's key; the token may now be forgotten. */
  migrated(plan: Extract<WebRuntimeAuthPlan, { kind: 'migrate' }>, deviceId: string): Promise<void>
  /** This host cannot take a key right now; stay on the token for this page load. */
  migrationUnavailable(): void
  /** A sealed device_revoked naming `deviceId`: delete the key only if it is ours. */
  deviceRevoked(deviceId: string): Promise<boolean>
  /** The host will take `replacement`; true once signing in with it is safe: stored, or its pairing is no longer the saved one. */
  linkExchanged?(replacement: string): boolean
  /** Another tab traded the link for a token other than `deviceToken`, or storage cannot be read to tell; retry. */
  replacedElsewhere?(deviceToken: string): boolean
  /** Send the token over v2 to hosts that take it (falling back for older hosts); keyed pages use keys instead. */
  tryV2Token?: boolean
}

/** A bearer token; legacy framing unless `tryV2Token` (pages that can never hold a device key). */
export function tokenOnlyCredentialSource(
  deviceToken: string,
  options: { tryV2Token?: boolean } = {}
): WebRuntimeCredentialSource {
  return {
    tryV2Token: options.tryV2Token === true,
    nextPlan: () => ({ kind: 'legacy-token', deviceToken }),
    migrated: async () => {},
    migrationUnavailable: () => {},
    deviceRevoked: async () => false
  }
}

export type WebRuntimeCredentialEnvironment = {
  environmentId: string
  hostPublicKeyB64: string
  deviceToken: string
  pairingRevision: number
  /** Persisted localStorage pairings retain legacy token fallback when keys are unavailable; session pairings stay memory-only. */
  storage: 'persisted' | 'session'
}

export function createWebRuntimeCredentialSource(args: {
  environment: WebRuntimeCredentialEnvironment
  support: KeyedWebDeviceKeySupport
  store: WebDeviceKeyStore
  subtle: SubtleCrypto | null
  /** Durably replace the stored token with a placeholder once the key is active. */
  forgetStoredToken: (deviceId: string) => void
  /** The key is gone (revoked); drop the pairing so the user re-pairs. */
  forgetPairing: () => void
}): WebRuntimeCredentialSource {
  const { environment, support, store, subtle } = args
  const recordId = webDeviceKeyId(environment.hostPublicKeyB64, environment.environmentId)
  let unavailable = false
  let tokenForgotten = environment.deviceToken.startsWith(MIGRATED_DEVICE_TOKEN_PREFIX)
  let sessionKey: { key: WebDeviceSigningKey; deviceId?: string } | null = null
  const legacy = (): WebRuntimeAuthPlan => ({
    kind: 'legacy-token',
    deviceToken: environment.deviceToken
  })

  const persistentPlan = (
    allowMigration: boolean
  ): WebRuntimeAuthPlan | Promise<WebRuntimeAuthPlan> =>
    // Why no store read: a code that never migrated must connect even if IndexedDB is broken.
    !subtle || (!tokenForgotten && (!allowMigration || unavailable))
      ? legacy()
      : storedKeyPlan(subtle)

  const storedKeyPlan = async (keySubtle: SubtleCrypto): Promise<WebRuntimeAuthPlan> => {
    let existing = await store.get(recordId)
    const recordRevision = existing?.pairingRevision ?? -Infinity
    // Why: another tab re-paired since this tab loaded; its key is not ours to use or delete.
    if (existing && recordRevision > environment.pairingRevision) {
      return legacy()
    }
    // Why: a re-pair saved a fresh code; a key from an earlier pairing may be refused for good.
    if (existing && recordRevision < environment.pairingRevision && !tokenForgotten) {
      await store.remove(recordId)
      existing = undefined
    }
    if (existing?.state === 'active' && existing.deviceId) {
      // Why: another tab (or a run that closed mid-migration) activated the key; drop the code.
      if (!tokenForgotten) {
        tokenForgotten = true
        args.forgetStoredToken(existing.deviceId)
      }
      return {
        kind: 'device-key',
        deviceId: existing.deviceId,
        key: webDeviceSigningKey(keySubtle, existing)
      }
    }
    if (tokenForgotten) {
      // Why: hosts always refuse the placeholder, so only a new pairing code can sign in again.
      throw createWebRuntimeUnauthorizedError('device-revoked')
    }
    const record = await getOrCreatePendingWebDeviceKey(
      store,
      keySubtle,
      recordId,
      environment.pairingRevision
    )
    return {
      kind: 'migrate',
      deviceToken: environment.deviceToken,
      key: webDeviceSigningKey(keySubtle, record),
      ephemeral: false,
      requiredCapabilities: [DEVICE_KEY_RUNTIME_CAPABILITY]
    }
  }

  const sessionPlan = (allowMigration: boolean): WebRuntimeAuthPlan => {
    if (sessionKey?.deviceId) {
      return { kind: 'device-key', deviceId: sessionKey.deviceId, key: sessionKey.key }
    }
    // Why: an existing stored pairing keeps its token exactly as before; it is never cut.
    if (!allowMigration || unavailable || environment.storage !== 'session' || tokenForgotten) {
      return legacy()
    }
    sessionKey ??= { key: createSessionDeviceSigningKey() }
    return {
      kind: 'migrate',
      deviceToken: environment.deviceToken,
      key: sessionKey.key,
      ephemeral: true,
      requiredCapabilities: [DEVICE_KEY_RUNTIME_CAPABILITY, DEVICE_KEY_EPHEMERAL_RUNTIME_CAPABILITY]
    }
  }

  return {
    nextPlan: (allowMigration) =>
      support === 'persistent' ? persistentPlan(allowMigration) : sessionPlan(allowMigration),
    migrated: async (plan, deviceId) => {
      if (plan.ephemeral) {
        sessionKey = { key: plan.key, deviceId }
      } else {
        const record = await store.get(recordId)
        if (!record || record.publicKeyB64 !== plan.key.publicKeyB64) {
          throw new Error('The device key changed while it was being registered')
        }
        // Why first: the token is deleted only after the key record is durably active.
        await store.put({ ...record, state: 'active', deviceId })
      }
      tokenForgotten = true
      args.forgetStoredToken(deviceId)
    },
    migrationUnavailable: () => {
      unavailable = true
    },
    deviceRevoked: async (deviceId) => {
      if (sessionKey?.deviceId === deviceId) {
        sessionKey = null
        args.forgetPairing()
        return true
      }
      const record = support === 'persistent' ? await store.get(recordId) : undefined
      if (!record || record.deviceId !== deviceId) {
        return false
      }
      await store.remove(recordId)
      args.forgetPairing()
      return true
    }
  }
}

// Why: the host refuses a request token other than the one its socket authenticated with.
export function withoutMismatchedToken(plan: WebRuntimeAuthPlan | null, message: unknown): unknown {
  if (!plan || !message || typeof message !== 'object' || !('deviceToken' in message)) {
    return message
  }
  if (plan.kind !== 'device-key' && plan.deviceToken === message.deviceToken) {
    return message
  }
  return Object.fromEntries(Object.entries(message).filter(([key]) => key !== 'deviceToken'))
}

/** Opens with the next plan: in the same task when no key store is read, as before keys. */
export function withWebRuntimeAuthPlan(
  source: WebRuntimeCredentialSource,
  allowMigration: boolean,
  open: (plan: WebRuntimeAuthPlan) => void,
  // Neither plan could be built (e.g. IndexedDB broken for a migrated pairing): retry later.
  onUnavailable: () => void,
  // The pairing has no credential left; retrying cannot help.
  onRefused: (error: WebRuntimeClientError) => void
): void {
  let planned: WebRuntimeAuthPlan | Promise<WebRuntimeAuthPlan>
  try {
    planned = source.nextPlan(allowMigration)
  } catch (error) {
    planned = Promise.reject(error)
  }
  if (!(planned instanceof Promise)) {
    open(planned)
    return
  }
  void planned
    .catch((error: unknown) => {
      if (error instanceof WebRuntimeClientError) {
        throw error
      }
      console.warn('[web] Device key unavailable; using the pairing code.', error)
      source.migrationUnavailable()
      return source.nextPlan(false)
    })
    .then(open, (error: unknown) => {
      if (error instanceof WebRuntimeClientError) {
        onRefused(error)
        return
      }
      console.warn('[web] Device key store unavailable; will retry.', error)
      onUnavailable()
    })
}
