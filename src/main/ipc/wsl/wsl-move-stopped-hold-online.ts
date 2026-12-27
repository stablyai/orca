/** A WSL host that is up but can't take its distro's move keeps the bridge online, as a failed setup does. */
import type {
  WslMoveOrchestratorRecord,
  WslMoveOrchestratorState
} from '#shared/wsl-move/wsl-move-orchestrator-types'
import { wslMoveKeepsFailing } from '../../persistence/moving-wsl-projects/orchestration/wsl-move-orchestrator-failing'
import { HOST_NOT_WSL_LAUNCHED } from '../../persistence/moving-wsl-projects/orchestration/wsl-move-orchestrator-outcome'
import type { WslMoveOrchestratorStore } from '../../persistence/moving-wsl-projects/orchestration/wsl-move-orchestrator-store'
import {
  noteWslMoveFinished,
  noteWslMoveStopped,
  type WslMoveStoppedReason
} from '../../wsl/host-lifecycle/wsl-host-setup-failures'

/** Null for what the user chose, and for what still goes on by itself. */
export function wslMoveStoppedReason(
  record: Pick<WslMoveOrchestratorRecord, 'state' | 'failing'>
): WslMoveStoppedReason | null {
  const stopped = stoppedStateReason(record.state)
  if (stopped) {
    return stopped
  }
  const { kind } = record.state
  return (kind === 'backoff' || kind === 'waiting-for-host') && wslMoveKeepsFailing(record)
    ? 'keeps_failing'
    : null
}

function stoppedStateReason(state: WslMoveOrchestratorState): WslMoveStoppedReason | null {
  if (state.kind === 'backoff') {
    // Never parks: tried again for good, though only a restart of the server as a WSL host helps.
    return state.reason === HOST_NOT_WSL_LAUNCHED && (state.retries ?? 0) > 1
      ? 'host_update_required'
      : null
  }
  if (state.kind !== 'parked') {
    return null
  }
  switch (state.reason) {
    case 'manifest-too-large':
      return 'manifest_too_large'
    case 'host-update-required':
      return 'host_update_required'
    case 'export-incomplete':
      return 'export_incomplete'
    case 'attempts-exhausted':
      return 'attempts_exhausted'
    case 'path-conflict':
      return 'path_conflict'
    case 'stuck':
      return 'stuck'
    case 'not-now':
    case 'declined':
    case 'removal-pending':
    case 'finish-pending':
      return null
  }
}

function noteStoppedMoves(records: ReadonlyMap<string, WslMoveOrchestratorRecord>): void {
  for (const record of records.values()) {
    const { distro, state } = record
    const reason = wslMoveStoppedReason(record)
    if (reason) {
      void noteWslMoveStopped(distro, reason)
    } else if (state.kind === 'done') {
      void noteWslMoveFinished(distro)
    }
  }
}

/** On load too: a move an older build stopped is never tried again, so nothing else would tell. */
export function holdOnlineForStoppedMoves(
  store: WslMoveOrchestratorStore
): WslMoveOrchestratorStore {
  return {
    load: () => {
      const loaded = store.load()
      if (loaded.kind === 'readable') {
        noteStoppedMoves(loaded.records)
      }
      return loaded
    },
    save: (records, holdDistrosOnceListed) => {
      noteStoppedMoves(records)
      store.save(records, holdDistrosOnceListed)
    }
  }
}
