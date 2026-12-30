import type { PersistedMobileClientTabSelections } from '../../../../shared/orca-profiles/persisted-state-types'
import type { StoreRuntimeState } from '../store-runtime-state'
import type { WriteSchedulingOperations } from '../profile-writing/write-scheduling'

type MobileTabSelectionRuntime = Pick<StoreRuntimeState, 'state'>

export class MobileTabSelectionPersistence {
  constructor(
    private readonly runtime: MobileTabSelectionRuntime,
    private readonly scheduling: WriteSchedulingOperations
  ) {}

  getMobileClientTabSelections(): PersistedMobileClientTabSelections {
    return this.runtime.state.mobileClientTabSelectionsByDeviceId ?? {}
  }

  setMobileClientTabSelections(next: PersistedMobileClientTabSelections): void {
    this.runtime.state.mobileClientTabSelectionsByDeviceId = next
    this.scheduling.scheduleSave(['mobileClientTabSelectionsByDeviceId'])
  }
}
