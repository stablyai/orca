import type { QuiboMachineHealth } from '../../../../shared/quibo/control-room-types'
import type { QuiboComputerOption } from './quibo-shell-types'
import { formatComputerName } from './QuiboTopBar'

/** `health.address` is left out on purpose: it is the engine's host, often another computer. */
export function computerNameAndAddress(
  computer: QuiboComputerOption,
  health: QuiboMachineHealth | null
): { name: string; address: string | null } {
  return {
    name: formatComputerName(health?.hostname || computer.label),
    address: computer.address
  }
}
