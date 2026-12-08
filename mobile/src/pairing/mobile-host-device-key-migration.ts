import { Platform } from 'react-native'
import { DEVICE_KEY_RUNTIME_CAPABILITY } from '../../../src/shared/remote-runtime/pairing/device-key-capability'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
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
  client: Pick<RpcClient, 'getState' | 'onStateChange' | 'sendRequest' | 'getTranscriptHashB64'>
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
        capabilities
      })
      if (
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
        void maybeMigrate()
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
