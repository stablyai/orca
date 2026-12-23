import { readEnvironmentStoreRecords } from '../../../../shared/remote-runtime/host-store/runtime-environment-registry'

/** Raw records, not the listing: a host saved again under a record that can't be read is still
 *  saved, and its key can't be compared, so that rejects rather than answer no. */
export async function isHostStillSaved(
  userDataPath: string,
  hostPublicKeyB64: string
): Promise<boolean> {
  const records = await readEnvironmentStoreRecords(userDataPath)
  if (
    records.environments.some((environment) =>
      environment.endpoints.some((endpoint) => endpoint.publicKeyB64 === hostPublicKeyB64)
    )
  ) {
    return true
  }
  if (records.unreadable.length > 0) {
    throw new Error('Could not read every saved server to compare its host key')
  }
  return false
}
