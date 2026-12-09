import { Platform } from 'react-native'
import { DEVICE_KEY_RUNTIME_CAPABILITY } from '../../../src/shared/remote-runtime/pairing/device-key-capability'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { readActiveHostDeviceKey } from '../host-credentials/host-device-key-store'
import { migratePairedHostDeviceKey } from './mobile-device-key-registration'

function readCapabilitiesFromStatus(result: unknown): string[] | undefined {
  if (!result || typeof result !== 'object' || !('capabilities' in result)) {
    return undefined
  }
  return Array.isArray(result.capabilities)
    ? result.capabilities.filter((value): value is string => typeof value === 'string')
    : undefined
}

/** Silently registers an Ed25519 key for an already-paired host after a bearer v2 connect; next reconnect switches to key auth. */
export function watchHostDeviceKeyMigration(
  hostId: string,
  client: Pick<
    RpcClient,
    | 'getState'
    | 'onStateChange'
    | 'sendRequest'
    | 'getTranscriptHashB64'
    | 'isDeviceKeyAuthenticated'
  >
): () => void {
  if (Platform.OS === 'web') {
    return () => {}
  }
  let stopped = false
  let inFlight = false
  let settled = false

  const maybeMigrate = async (): Promise<void> => {
    if (stopped || inFlight || settled) {
      return
    }
    if (client.getState() !== 'connected' || client.isDeviceKeyAuthenticated?.()) {
      return
    }
    if (!client.getTranscriptHashB64?.()) {
      return
    }
    inFlight = true
    try {
      const existing = await readActiveHostDeviceKey(hostId)
      if (stopped) {
        return
      }
      if (existing) {
        settled = true
        return
      }
      const status = await client.sendRequest('status.get', undefined, {
        timeoutMs: 8_000,
        failWhenDisconnected: true
      })
      if (stopped || !status.ok) {
        return
      }
      const capabilities = readCapabilitiesFromStatus(status.result)
      const registered = await migratePairedHostDeviceKey({
        hostId,
        client,
        capabilities
      })
      if (
        registered ||
        (capabilities !== undefined && !capabilities.includes(DEVICE_KEY_RUNTIME_CAPABILITY))
      ) {
        // Settle once registered or host explicitly lacks capability; keep transient registration failures retryable.
        settled = true
      }
    } catch {
      // Transient transport error: leave unsettled so a later connect can retry cleanly.
    } finally {
      inFlight = false
    }
  }

  const unsubscribe = client.onStateChange((state) => {
    if (state === 'connected') {
      void maybeMigrate()
    }
  })
  if (client.getState() === 'connected') {
    void maybeMigrate()
  }

  return () => {
    stopped = true
    unsubscribe()
  }
}
