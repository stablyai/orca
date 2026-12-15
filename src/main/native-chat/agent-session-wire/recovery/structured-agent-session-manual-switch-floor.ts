import type { AutomaticSwitchAdapter } from '../../../providers/accounts/automatic-switch-adapter'

// Resume can lower the quota cutoff, but never undo a manual choice for an older live child.
const manualFloors = new WeakMap<AutomaticSwitchAdapter, number>()

export function manualSwitchFloorForChild(adapter?: AutomaticSwitchAdapter): number | undefined {
  if (!adapter) {
    return undefined
  }
  const floor = adapter.after()
  if (!Number.isFinite(floor)) {
    return undefined
  }
  const previous = manualFloors.get(adapter)
  if (previous !== undefined && previous >= floor) {
    return previous
  }
  manualFloors.set(adapter, floor)
  return floor
}
