import {
  readHostDeviceToken,
  writeHostDeviceToken
} from '../host-credentials/host-device-token-store'
import {
  isMigratedDeviceToken,
  migratedDeviceTokenFor
} from '../host-credentials/mobile-device-key'
import {
  readMobileRelayCredentialBundle,
  writeMobileRelayCredentialBundle
} from '../host-credentials/mobile-relay-credential-bundle'
import { markHostCredentialWrite } from '../host-credentials/host-credential-write-revision'
import { enqueueHostListMutation } from './host-list-mutation-queue'
import { readStoredHostProfilesForMutation } from './host-metadata-store'
import { replaceCachedHostDeviceToken } from './host-store'

/** Once a host authenticates with its Ed25519 device key, replace any leftover bearer secret with a non-secret sentinel. */
export async function scrubMigratedHostDeviceToken(
  hostId: string,
  deviceId: string
): Promise<void> {
  const sentinel = migratedDeviceTokenFor(deviceId)
  try {
    await enqueueHostListMutation(async () => {
      const hosts = await readStoredHostProfilesForMutation()
      if (!hosts.some(({ id }) => id === hostId)) {
        return
      }
      const currentToken = await readHostDeviceToken(hostId)
      if (currentToken && !isMigratedDeviceToken(currentToken)) {
        markHostCredentialWrite(hostId)
        await writeHostDeviceToken(hostId, sentinel)
        replaceCachedHostDeviceToken(hostId, sentinel)
      }
      const bundle = await readMobileRelayCredentialBundle(hostId)
      if (bundle && !isMigratedDeviceToken(bundle.deviceToken)) {
        await writeMobileRelayCredentialBundle({ ...bundle, deviceToken: sentinel })
      }
    })
  } catch {
    // Best-effort post-auth cleanup; retried on the next device-key sign-in.
  }
}
