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

/** Register a paired phone's key, or refresh its generic label on hosts that support it. */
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
  let reconnectPending = false

  const maybeMigrate = async (): Promise<void> => {
    if (stopped || settled) {
      return
    }
    if (inFlight) {
      reconnectPending = true
      return
    }
    if (client.getState() !== 'connected') {
      return
    }
    if (!client.getTranscriptHashB64?.()) {
      return
    }
    inFlight = true
    reconnectPending = false
    try {
      const isDeviceKeyAuthenticated = client.isDeviceKeyAuthenticated?.() === true
      if (!isDeviceKeyAuthenticated) {
        const existing = await readActiveHostDeviceKey(hostId)
        if (stopped || reconnectPending || existing) {
          // Never re-register an active key over a bearer fallback session; wait for key auth.
          return
        }
      }
      const status = await client.sendRequest('status.get', undefined, {
        timeoutMs: 8_000,
        failWhenDisconnected: true
      })
      if (stopped || reconnectPending || !status.ok) {
        return
      }
      const capabilities = readCapabilitiesFromStatus(status.result)
      const registered = await migratePairedHostDeviceKey({
        hostId,
        client,
        capabilities,
        isDeviceKeyAuthenticated,
        shouldAbort: () => stopped || reconnectPending
      })
      if (
        !stopped &&
        !reconnectPending &&
        (registered ||
          (capabilities !== undefined && !capabilities.includes(DEVICE_KEY_RUNTIME_CAPABILITY)))
      ) {
        // Settle once registered or host explicitly lacks capability; keep transient registration failures retryable.
        settled = true
      }
    } catch {
      // Transient transport error: leave unsettled so a later connect can retry cleanly.
    } finally {
      inFlight = false
      if (reconnectPending) {
        reconnectPending = false
        if (!stopped && !settled) {
          void maybeMigrate()
        }
      }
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
