import { readFileSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { PersistedMobileClientTabSelections } from '../../../../shared/orca-profiles/persisted-state-types'
import { writeFileDurableSync } from '../../../filesystem/durable-file-write'
import type { StoreRuntimeState } from '../store-runtime-state'
import type { WriteSchedulingOperations } from '../profile-writing/write-scheduling'
import { scheduleSave } from '../profile-writing/write-scheduling'
import type { WriteFlushBarrierOperations } from '../profile-writing/write-flush-barriers'

type MobileTabSelectionRuntime = Pick<StoreRuntimeState, 'state' | 'dataFile'>

const EXPOSURE_MARKER_FILE_NAME = 'mobile-exposure-marker.json'

const mobileTabSelectionPersistenceContext = Symbol('MobileTabSelectionPersistence')
type MobileTabSelectionPersistenceContext = {
  runtime: MobileTabSelectionRuntime
  scheduling: WriteSchedulingOperations
  flushBarriers: WriteFlushBarrierOperations
  markerWrites: number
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
      markerWrites: 0
    }
  }

  getMobileClientTabSelections(): PersistedMobileClientTabSelections {
    const { runtime } = this[mobileTabSelectionPersistenceContext]
    const saved = runtime.state.mobileClientTabSelectionsByDeviceId ?? {}
    // A crash may have lost an exposure the marker still holds; it only fills gaps, never replaces a pick.
    const lost = readExposureMarker(runtime.dataFile)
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
      writeExposureMarker(runtime.dataFile, next)
    }
    runtime.state.mobileClientTabSelectionsByDeviceId = next
    scheduleSave(scheduling, ['mobileClientTabSelectionsByDeviceId'])
    if (!options.durable) {
      return
    }
    flushBarriers.flushTracked()
    flushBarriers.flushPendingOrThrowAsync({ trackedOnly: true }).then(
      () => {
        if (context.markerWrites === mark) {
          rmSync(exposureMarkerFile(runtime.dataFile), { force: true })
        }
      },
      () => {}
    )
  }
}

function exposureMarkerFile(dataFile: string): string {
  return join(dirname(dataFile), EXPOSURE_MARKER_FILE_NAME)
}

function writeExposureMarker(
  dataFile: string,
  selections: PersistedMobileClientTabSelections
): void {
  const file = exposureMarkerFile(dataFile)
  const worktreesByClient = Object.fromEntries(
    Object.entries(selections).map(([clientId, byWorktree]) => [clientId, Object.keys(byWorktree)])
  )
  writeFileDurableSync(`${file}.tmp`, file, JSON.stringify(worktreesByClient))
}

function readExposureMarker(dataFile: string): Record<string, string[]> {
  try {
    const parsed: unknown = JSON.parse(readFileSync(exposureMarkerFile(dataFile), 'utf8'))
    if (!parsed || typeof parsed !== 'object') {
      return {}
    }
    return Object.fromEntries(
      Object.entries(parsed).flatMap(([clientId, ids]) =>
        Array.isArray(ids) ? [[clientId, ids.filter((id) => typeof id === 'string')]] : []
      )
    )
  } catch {
    return {}
  }
}
