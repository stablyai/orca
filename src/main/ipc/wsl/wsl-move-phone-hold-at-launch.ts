import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { E2EE_KEYPAIR_FILENAME } from '../../../shared/remote-runtime/host-store/runtime-e2ee-keypair-file'
import { isUnreadableError } from '../../../shared/secure-storage/secure-file'
import { getCanonicalUserDataPath } from '../../persistence/loading-store/user-data-path'
import { HOST_INSTANCE_FILENAME } from '../../runtime/host-instance-identity'
import { readPersistedPairedDevices } from '../../runtime/rpc/server/pairing/device-registry-file-read'
import { PhoneHoldStart } from './wsl-move-phone-hold-start'
import { relayedPhoneHold } from './wsl-move-relayed-phones'

/** Whether a phone will hold Orca's own moves, read from disk before the pairing server loads. */
export async function phoneHoldsWslMoves(userDataPath: string): Promise<boolean> {
  const holdStart = new PhoneHoldStart(userDataPath)
  // The pairing server's own path, which can differ from `userDataPath`.
  const pairingPath = getCanonicalUserDataPath()
  const [{ devices, readable }, identityReadable] = await Promise.all([
    readPersistedPairedDevices(pairingPath),
    pairingIdentityReadable(pairingPath),
    holdStart.loaded
  ])
  const hold = relayedPhoneHold(
    {
      isReadable: () => readable && identityReadable,
      listDevices: () => devices,
      getDevice: (id) => devices.find(({ deviceId }) => deviceId === id) ?? null
    },
    Date.now(),
    // Only the running pairing server knows that an earlier hold ended.
    { since: (reasons, now) => holdStart.since(reasons, now, true) }
  )
  return hold !== null
}

/** The pairing server loads no device list without these, so the moves are held then too. */
async function pairingIdentityReadable(pairingPath: string): Promise<boolean> {
  const reads = await Promise.all(
    [E2EE_KEYPAIR_FILENAME, HOST_INSTANCE_FILENAME].map((name) =>
      readFile(join(pairingPath, name)).then(
        () => true,
        (error: unknown) => !isUnreadableError(error)
      )
    )
  )
  return reads.every(Boolean)
}
