import type { PairedServerSavedPortForwards } from '../../../shared/remote-runtime/host-catalog/paired-server-saved-port-forwards'
import type { StoreRuntimeState } from '../../persistence/loading-store/store-runtime-state'
import type { WriteSchedulingOperations } from '../../persistence/loading-store/profile-writing/write-scheduling'

type PairedPortForwardRuntime = Pick<StoreRuntimeState, 'state'>

export class PairedPortForwardPersistence {
  constructor(
    private readonly runtime: PairedPortForwardRuntime,
    private readonly scheduling: WriteSchedulingOperations
  ) {}

  /** As saved; read each record through readPairedServerSavedPortForwards. */
  getPairedPortForwards(): Readonly<Record<string, unknown>> {
    return this.runtime.state.pairedPortForwards ?? {}
  }

  /** Null forgets the server. Saves only on change. */
  setPairedPortForwards(environmentId: string, record: PairedServerSavedPortForwards | null): void {
    const { runtime, scheduling } = this
    const { [environmentId]: previous, ...others } = runtime.state.pairedPortForwards ?? {}
    const unchanged =
      record === null
        ? previous === undefined
        : previous !== undefined && JSON.stringify(previous) === JSON.stringify(record)
    if (unchanged) {
      return
    }
    runtime.state.pairedPortForwards = record ? { ...others, [environmentId]: record } : others
    scheduling.scheduleSave(['pairedPortForwards'])
  }
}
