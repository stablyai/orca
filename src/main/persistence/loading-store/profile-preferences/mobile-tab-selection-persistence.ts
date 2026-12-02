import type { PersistedMobileClientTabSelections } from '../../../../shared/orca-profiles/persisted-state-types'
import type { StoreRuntimeState } from '../store-runtime-state'
import type { WriteSchedulingOperations } from '../profile-writing/write-scheduling'
import { scheduleSave } from '../profile-writing/write-scheduling'
import type { WriteFlushBarrierOperations } from '../profile-writing/write-flush-barriers'

type MobileTabSelectionRuntime = Pick<StoreRuntimeState, 'state'>

const mobileTabSelectionPersistenceContext = Symbol('MobileTabSelectionPersistence')
type MobileTabSelectionPersistenceContext = {
  runtime: MobileTabSelectionRuntime
  scheduling: WriteSchedulingOperations
  flushBarriers: WriteFlushBarrierOperations
}

export class MobileTabSelectionPersistence {
  readonly [mobileTabSelectionPersistenceContext]: MobileTabSelectionPersistenceContext

  constructor(
    runtime: MobileTabSelectionRuntime,
    scheduling: WriteSchedulingOperations,
    flushBarriers: WriteFlushBarrierOperations
  ) {
    this[mobileTabSelectionPersistenceContext] = { runtime, scheduling, flushBarriers }
  }

  getMobileClientTabSelections(): PersistedMobileClientTabSelections {
    return (
      this[mobileTabSelectionPersistenceContext].runtime.state
        .mobileClientTabSelectionsByDeviceId ?? {}
    )
  }

  /** A durable write starts now instead of after the debounce: a phone's first exposure must survive a crash. */
  setMobileClientTabSelections(
    next: PersistedMobileClientTabSelections,
    options: { durable?: boolean } = {}
  ): void {
    const { runtime, scheduling, flushBarriers } = this[mobileTabSelectionPersistenceContext]
    runtime.state.mobileClientTabSelectionsByDeviceId = next
    scheduleSave(scheduling, ['mobileClientTabSelectionsByDeviceId'])
    if (options.durable) {
      flushBarriers.flushTracked()
    }
  }
}
