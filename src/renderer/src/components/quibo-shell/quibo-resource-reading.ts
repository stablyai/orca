import type { QuiboMachineHealth } from '../../../../shared/quibo/control-room-types'
import type { QuiboComputerOption, QuiboMachineOverview } from './quibo-shell-types'

export const STATUS_BAR_BUTTON =
  'inline-flex min-w-0 items-center gap-1.5 rounded px-1.5 py-0.5 outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:bg-accent'
export const STATUS_BAR_PLAIN_TEXT = 'hover:text-foreground data-[state=open]:text-foreground'

const LOW_RAM_FREE_PERCENT = 30

export function hasRamPressure(health: QuiboMachineHealth | null): boolean {
  return health !== null && health.memoryFreePercent < LOW_RAM_FREE_PERCENT
}

/** The computer the status bar shows; for All Machines, the one with the least free RAM. */
export function indicatorComputer(
  activeComputer: QuiboComputerOption,
  fleet: readonly QuiboMachineOverview[]
): QuiboMachineOverview | null {
  if (!activeComputer.isAllMachines) {
    return fleet.find(({ computer }) => computer.id === activeComputer.id) ?? null
  }
  const free = ({ health }: QuiboMachineOverview): number => health?.memoryFreePercent ?? Infinity
  return fleet.reduce<QuiboMachineOverview | null>(
    (least, entry) => (least === null || free(entry) < free(least) ? entry : least),
    null
  )
}
