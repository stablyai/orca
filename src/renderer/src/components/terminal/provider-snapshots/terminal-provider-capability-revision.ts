import { invalidateTerminalParkingPtyInputs } from '@/store/terminals/parking/terminal-parking-input-owner'
import { createListenerSet } from '../../../../../shared/collections/listener-set'
let capabilityRevision = 0
const capabilityRevisionListeners = createListenerSet()

export function publishTerminalProviderCapabilityChange(ptyIds?: Iterable<string>): void {
  invalidateTerminalParkingPtyInputs(ptyIds)
  capabilityRevision += 1
  capabilityRevisionListeners.notify()
}

export const subscribeTerminalProviderSnapshotCapability = capabilityRevisionListeners.subscribe

export function getTerminalProviderSnapshotCapabilityRevision(): number {
  return capabilityRevision
}
