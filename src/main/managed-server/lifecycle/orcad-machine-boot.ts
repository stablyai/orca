/** Which boot of which machine answered, so a later boot can prove that earlier runs ended. */
import type { OrcadSlotOptions } from '../activation/orcad-recovery-slot'
import { isWindowsRemoteHost } from '../../ssh/remote-host/ssh-remote-platform'

/** Seconds come from the host's own clock, so desktop clock skew never enters the comparison. */
export type MachineBoot = { bootId: string; machine: string; bootedAt: number; readAt: number }

/** Linux only; null elsewhere or when any part is missing. */
export async function readMachineBoot(slot: OrcadSlotOptions): Promise<MachineBoot | null> {
  if (isWindowsRemoteHost(slot.host)) {
    return null
  }
  try {
    const { execOrcadRemote } = await import('../install/orcad-remote-runtime-control')
    const lines = (await execOrcadRemote(slot, ORCAD_MACHINE_BOOT_COMMAND)).trim().split('\n')
    const [bootId, hostname, machineId, bootedAt, readAt] = lines.map((line) => line.trim())
    const seconds = (value: string | undefined): number | null =>
      value && /^\d+$/.test(value) ? Number(value) : null
    const booted = seconds(bootedAt)
    const read = seconds(readAt)
    return lines.length === 5 && bootId && hostname && machineId && booted !== null && read !== null
      ? { bootId, machine: `${hostname}\n${machineId}`, bootedAt: booted, readAt: read }
      : null
  } catch {
    return null
  }
}

/** Exported for its shell test. */
export const ORCAD_MACHINE_BOOT_COMMAND =
  '{ cat /proc/sys/kernel/random/boot_id && uname -n && cat /etc/machine-id && ' +
  // Builtins: minimal distros ship no awk (#65477).
  'while read -r orcad_key orcad_value; do if [ "$orcad_key" = btime ]; then ' +
  'printf "%s\\n" "$orcad_value"; break; fi; done < /proc/stat && date +%s; } 2>/dev/null || :'
