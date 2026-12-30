import { isOrcadInstallDirLive } from '../../managed-server/install/cleanup/orcad-remote-gc'
import { slotsWithRunningProcesses } from '../../managed-server/install/orcad-slot-processes'
import { remoteBasename } from '../../ssh/remote-host/ssh-remote-platform'
import type { OrcadSlotOptions } from '../../managed-server/activation/orcad-recovery-slot'

/** True unless both the server's pid file and a process scan prove nothing runs from the slot. */
export async function isWslOrcadSlotInUse(
  slot: OrcadSlotOptions,
  slotDir: string
): Promise<boolean> {
  if (await isOrcadInstallDirLive(slot, slotDir)) {
    return true
  }
  const inUse = await slotsWithRunningProcesses(slot, [remoteBasename(slotDir, slot.host)])
  return !inUse || inUse.length > 0
}
