import type { PersistedMobileClientTabSelections } from '../../../../shared/orca-profiles/persisted-state-types'
import { markerOf, pruneMarker, readMarker, writeMarker } from './mobile-exposure-marker'
import type { ExposureMarker } from './mobile-exposure-marker'
import type { StoreRuntimeState } from '../store-runtime-state'
import type { WriteSchedulingOperations } from '../profile-writing/write-scheduling'
import { scheduleSave } from '../profile-writing/write-scheduling'
import type { WriteFlushBarrierOperations } from '../profile-writing/write-flush-barriers'

type MobileTabSelectionRuntime = Pick<StoreRuntimeState, 'state' | 'dataFile'>

const mobileTabSelectionPersistenceContext = Symbol('MobileTabSelectionPersistence')
type MobileTabSelectionPersistenceContext = {
  runtime: MobileTabSelectionRuntime
  scheduling: WriteSchedulingOperations
  flushBarriers: WriteFlushBarrierOperations
  markerWrites: number
  /** What the marker file holds; read once, then kept in step with every write. */
  marker: ExposureMarker | null
}

export class MobileTabSelectionPersistence {
  readonly [mobileTabSelectionPersistenceContext]: MobileTabSelectionPersistenceContext

  constructor(
    runtime: MobileTabSelectionRuntime,
    scheduling: WriteSchedulingOperations,
    flushBarriers: WriteFlushBarrierOperations
  ) {
    this[mobileTabSelectionPersistenceContext] = {
      runtime,
      scheduling,
      flushBarriers,
      markerWrites: 0,
      marker: null
    }
  }

  getMobileClientTabSelections(): PersistedMobileClientTabSelections {
    const context = this[mobileTabSelectionPersistenceContext]
    const saved = context.runtime.state.mobileClientTabSelectionsByDeviceId ?? {}
    // A crash may have lost an exposure the marker still holds; it only fills gaps, never replaces a pick.
    const lost = (context.marker ??= readMarker(context.runtime.dataFile))
    if (Object.keys(lost).length === 0) {
      return saved
    }
    const merged = { ...saved }
    for (const [clientId, worktreeIds] of Object.entries(lost)) {
      merged[clientId] = { ...merged[clientId] }
      for (const worktreeId of worktreeIds) {
        merged[clientId][worktreeId] ??= {
          activeTabId: null,
          activeGroupId: null,
          activeTabIdByGroupId: {},
          exposedOnly: true
        }
      }
    }
    return merged
  }

  /** A durable write starts now instead of after the debounce: a phone's first exposure must survive a crash. */
  setMobileClientTabSelections(
    next: PersistedMobileClientTabSelections,
    options: { durable?: boolean } = {}
  ): void {
    const context = this[mobileTabSelectionPersistenceContext]
    const { runtime, scheduling, flushBarriers } = context
    // The state write may be asynchronous or refused during maintenance, so a crash could lose it.
    // This marker is on disk before the exposure is returned and goes away only once the write lands.
    // A marker that cannot be written throws before anything changes: the caller must not show the exposure.
    const mark = options.durable ? ++context.markerWrites : 0
    if (options.durable) {
      writeMarker(runtime.dataFile, markerOf(next))
      context.marker = markerOf(next)
    }
    runtime.state.mobileClientTabSelectionsByDeviceId = next
    scheduleSave(scheduling, ['mobileClientTabSelectionsByDeviceId'])
    if (!options.durable) {
      // A client or worktree forgotten while a marker is pending must not come back from it after a restart.
      context.marker ??= readMarker(runtime.dataFile)
      this.settleMarker(pruneMarker(context.marker, next))
      return
    }
    flushBarriers.flushTracked()
    flushBarriers.flushPendingOrThrowAsync({ trackedOnly: true }).then(
      () => context.markerWrites === mark && this.settleMarker({}),
      () => {}
    )
  }

  /** Best effort: a marker left behind only keeps an extra exposure, which fails closed. */
  private settleMarker(marker: ExposureMarker): void {
    const context = this[mobileTabSelectionPersistenceContext]
    const held = JSON.stringify(context.marker)
    if (JSON.stringify(marker) === held) {
      return
    }
    try {
      writeMarker(context.runtime.dataFile, marker)
      context.marker = marker
    } catch (error) {
      console.error('[persistence] Failed to update the mobile exposure marker:', error)
    }
  }
}
