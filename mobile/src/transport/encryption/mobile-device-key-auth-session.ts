import {
  deleteHostDeviceKey,
  hasLoadedHostDeviceKey,
  onHostDeviceKeyMutated,
  peekActiveHostDeviceKey,
  readHostDeviceKey
} from '../../host-credentials/host-device-key-store'
import {
  isMigratedDeviceToken,
  signMobileDeviceProof
} from '../../host-credentials/mobile-device-key'
import { scrubMigratedHostDeviceToken } from '../../host-catalog/scrub-migrated-host-token'
import { isHostCatalogObserver } from '../../host-catalog/host-action'
import {
  PairedE2EEAuthenticationError,
  type PairedE2EEClientCredential
} from '../../../../src/shared/remote-runtime/relay/client/paired-e2ee-v2-physical-channel'
import type { MobileDeviceKeyAuthSession } from './mobile-device-key-auth-contract'

// Shared across Direct and Relay dials for a host when a downgraded desktop rejects a key while a live bearer token remains.
const bearerFallbackHosts = new Set<string>()
onHostDeviceKeyMutated((hostId) => bearerFallbackHosts.delete(hostId))

export function clearMobileDeviceKeyBearerFallback(hostId?: string): void {
  if (hostId === undefined) {
    bearerFallbackHosts.clear()
  } else {
    bearerFallbackHosts.delete(hostId)
  }
}

export function prepareMobileDeviceKeyAuthSession(args: {
  hostId?: string
  allowDeviceKey: boolean
  deviceToken: string
}): MobileDeviceKeyAuthSession {
  // Only the pairing process can retire a token or key. A late callback in another
  // process may refer to a previous pairing that used the very same host ID.
  const observer = isHostCatalogObserver()
  const fallbackLatched = args.hostId !== undefined && bearerFallbackHosts.has(args.hostId)
  const useDeviceKey = args.allowDeviceKey && !fallbackLatched
  const activeKey = useDeviceKey && args.hostId ? peekActiveHostDeviceKey(args.hostId) : null
  if (!activeKey && useDeviceKey && args.hostId) {
    void readHostDeviceKey(args.hostId).catch(() => null)
  }
  const credentialNotReady =
    !activeKey &&
    isMigratedDeviceToken(args.deviceToken) &&
    args.hostId !== undefined &&
    !hasLoadedHostDeviceKey(args.hostId)
  const authCredential: PairedE2EEClientCredential | undefined = activeKey
    ? {
        kind: 'device-key',
        deviceId: activeKey.deviceId,
        signProof: (transcriptHashB64) =>
          signMobileDeviceProof(activeKey.secretKeyB64, 'auth', transcriptHashB64)
      }
    : undefined

  let authenticated = false
  return {
    authCredential,
    deviceKeyId: activeKey?.deviceId ?? null,
    credentialNotReady,
    onAuthenticated: () => {
      authenticated = true
      if (!observer && activeKey && args.hostId) {
        void scrubMigratedHostDeviceToken(args.hostId, activeKey.deviceId)
      }
    },
    onAuthRejected: (error) => {
      if (authenticated || !(error instanceof PairedE2EEAuthenticationError)) {
        return 'reject'
      }
      if (error.code === 'registry_unavailable') {
        return 'retry'
      }
      if (!activeKey) {
        return 'reject'
      }
      if (error.code === 'device_revoked' && error.deviceId === activeKey.deviceId && args.hostId) {
        if (!observer) {
          void deleteHostDeviceKey(args.hostId).catch(() => undefined)
        }
        return 'reject'
      }
      if (error.code !== 'device_revoked' && !isMigratedDeviceToken(args.deviceToken)) {
        // Downgraded desktop or unsynced key: fall back to the live bearer token across Direct and Relay without locking the user out.
        if (args.hostId) {
          bearerFallbackHosts.add(args.hostId)
        }
        return 'fallback-to-token'
      }
      return 'reject'
    }
  }
}
