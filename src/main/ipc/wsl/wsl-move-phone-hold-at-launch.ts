import { getCanonicalUserDataPath } from '../../persistence/loading-store/user-data-path'
import { readPersistedPairedDevices } from '../../runtime/rpc/server/pairing/device-registry-file-read'
import { PhoneHoldStart } from './wsl-move-phone-hold-start'
import { relayedPhoneHold } from './wsl-move-relayed-phones'

/** Whether a phone will hold Orca's own moves, read from disk before the pairing server loads. */
export async function phoneHoldsWslMoves(userDataPath: string): Promise<boolean> {
  const holdStart = new PhoneHoldStart(userDataPath)
  // The pairing server's own path, which can differ from `userDataPath`.
  const [{ devices, readable }] = await Promise.all([
    readPersistedPairedDevices(getCanonicalUserDataPath()),
    holdStart.loaded
  ])
  const hold = relayedPhoneHold(
    {
      isReadable: () => readable,
      listDevices: () => devices,
      getDevice: (id) => devices.find(({ deviceId }) => deviceId === id) ?? null
    },
    Date.now(),
    holdStart
  )
  return hold !== null
}
