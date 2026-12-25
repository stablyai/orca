import type { HostRepoCatalogSnapshot } from '../../shared/execution-host/host-repo-catalog-snapshot'
import type { StoreRuntimeState } from '../persistence/loading-store/store-runtime-state'
import type { WriteSchedulingOperations } from '../persistence/loading-store/profile-writing/write-scheduling'

type HostRepoCatalogSnapshotRuntime = Pick<StoreRuntimeState, 'state'>

export class HostRepoCatalogSnapshotPersistence {
  constructor(
    private readonly runtime: HostRepoCatalogSnapshotRuntime,
    private readonly scheduling: WriteSchedulingOperations
  ) {}

  getHostRepoCatalogSnapshots(): Record<string, HostRepoCatalogSnapshot> {
    return this.runtime.state.hostRepoCatalogSnapshots ?? {}
  }

  /** Null forgets the host. Saves only on change: every catalog refresh lands here. */
  setHostRepoCatalogSnapshot(
    environmentId: string,
    snapshot: HostRepoCatalogSnapshot | null
  ): void {
    const { runtime, scheduling } = this
    const { [environmentId]: previous, ...others } = runtime.state.hostRepoCatalogSnapshots ?? {}
    const unchanged =
      snapshot === null
        ? previous === undefined
        : previous !== undefined && JSON.stringify(previous) === JSON.stringify(snapshot)
    if (unchanged) {
      return
    }
    runtime.state.hostRepoCatalogSnapshots = snapshot
      ? { ...others, [environmentId]: snapshot }
      : others
    scheduling.scheduleSave(['hostRepoCatalogSnapshots'])
  }
}
