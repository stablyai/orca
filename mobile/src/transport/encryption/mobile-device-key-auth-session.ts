import {
  deleteHostDeviceKey,
  peekActiveHostDeviceKey,
  readHostDeviceKey
} from '../../host-credentials/host-device-key-store'
import {
  isMigratedDeviceToken,
  signMobileDeviceProof
} from '../../host-credentials/mobile-device-key'
import { scrubMigratedHostDeviceToken } from '../../host-catalog/scrub-migrated-host-token'
import {
  MobileE2EEAuthenticationError,
  type MobileE2EEV2AuthCredential
} from './mobile-e2ee-v2-physical-channel'
import type { MobileDeviceKeyAuthSession } from './mobile-device-key-auth-contract'

export type {
  MobileDeviceKeyAuthSession,
  MobileDeviceKeyRejectionDisposition,
  PrepareMobileDeviceKeyAuth
} from './mobile-device-key-auth-contract'

export function prepareMobileDeviceKeyAuthSession(args: {
  hostId?: string
  allowDeviceKey: boolean
  deviceToken: string
}): MobileDeviceKeyAuthSession {
  const activeKey = args.allowDeviceKey && args.hostId ? peekActiveHostDeviceKey(args.hostId) : null
  if (!activeKey && args.allowDeviceKey && args.hostId) {
    void readHostDeviceKey(args.hostId).catch(() => null)
  }
  const authCredential: MobileE2EEV2AuthCredential | undefined = activeKey
    ? {
        kind: 'device-key',
        deviceId: activeKey.deviceId,
        signProof: (transcriptHashB64) =>
          signMobileDeviceProof(activeKey.secretKeyB64, 'auth', transcriptHashB64)
      }
    : undefined

  return {
    authCredential,
    deviceKeyId: activeKey?.deviceId ?? null,
    onAuthenticated: () => {
      if (activeKey && args.hostId) {
        void scrubMigratedHostDeviceToken(args.hostId, activeKey.deviceId)
      }
    },
    onAuthRejected: (error) => {
      const authError = error instanceof MobileE2EEAuthenticationError ? error : undefined
      if (authError?.code === 'registry_unavailable') {
        return 'retry'
      }
      if (!activeKey) {
        return 'reject'
      }
      if (
        authError?.code === 'device_revoked' &&
        authError.deviceId === activeKey.deviceId &&
        args.hostId
      ) {
        void deleteHostDeviceKey(args.hostId).catch(() => undefined)
        return 'reject'
      }
      if (authError?.code !== 'device_revoked' && !isMigratedDeviceToken(args.deviceToken)) {
        // Downgraded desktop or unsynced key: fall back to the live bearer token without locking the user out.
        return 'fallback-to-token'
      }
      return 'reject'
    }
  }
}
