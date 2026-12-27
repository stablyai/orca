/** A WSL host that is up but can't take its distro's move keeps the bridge online, as a failed setup does. */
import type { WslMoveStoppedReason } from '#shared/remote-runtime/wsl-hosts/wsl-bridge-hold-reason'
import type { WslMoveBlockerKind } from '#shared/wsl-move/wsl-move-driver-types'
import { wslMoveJournalKey } from '#shared/wsl-move/wsl-move-cutover'
import type {
  WslMoveOrchestratorRecord,
  WslMoveOrchestratorState
} from '#shared/wsl-move/wsl-move-orchestrator-types'
import { wslMoveKeepsFailing } from '../../persistence/moving-wsl-projects/orchestration/wsl-move-orchestrator-failing'
import { HOST_NOT_WSL_LAUNCHED } from '../../persistence/moving-wsl-projects/orchestration/wsl-move-orchestrator-outcome'
import type { WslMoveOrchestratorStore } from '../../persistence/moving-wsl-projects/orchestration/wsl-move-orchestrator-store'
import {
  noteWslMoveOpenWork,
  noteWslMovesRead,
  noteWslMoveStateLost,
  noteWslMoveStopped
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
  const tries = kind === 'backoff' || kind === 'waiting-for-host' || kind === 'pending'
  return tries && wslMoveKeepsFailing(record) ? 'keeps_failing' : null
}

/** Open work the user can't end with a click. */
const LASTING_BLOCKERS: Partial<Record<WslMoveBlockerKind, WslMoveStoppedReason>> = {
  'agent-not-resumable': 'blocked_agent_not_resumable',
  unverifiable: 'blocked_unverifiable',
  'scrollback-too-large': 'blocked_scrollback_too_large'
}

function lastingOpenWork(state: WslMoveOrchestratorState): WslMoveStoppedReason | null {
  const blockers = state.kind === 'deferred' ? state.blockers : []
  return (
    blockers
      // Only Wait is offered for a terminal that is still starting.
      .filter(({ actions }) => actions.some((action) => action !== 'wait'))
      .flatMap(({ kind }) => LASTING_BLOCKERS[kind] ?? [])
      .at(0) ?? null
  )
}

function stoppedStateReason(state: WslMoveOrchestratorState): WslMoveStoppedReason | null {
  if (state.kind === 'backoff') {
    // Never parks: tried again for good, though only a restart of the server as a WSL host helps.
    return state.reason === HOST_NOT_WSL_LAUNCHED && (state.retries ?? 0) > 1
      ? 'host_update_required'
      : null
  }
  if (state.kind === 'distro-replaced') {
    // Without one of these the user's Move is still untried, or can simply be clicked again.
    const failed =
      state.error || state.failed === 'folders-unreadable' || state.failed === 'registry-unreadable'
    return failed ? 'replaced_distro_failed' : null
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
    const reason = wslMoveStoppedReason(record)
    if (reason) {
      void noteWslMoveStopped(record.distro, reason)
    }
    const { distro, state } = record
    // A newer check of the same work: other states say nothing of it.
    if (state.kind === 'deferred' || state.kind === 'moving') {
      void noteWslMoveOpenWork(distro, lastingOpenWork(state))
    }
    if (state.kind === 'parked' && (state.stateLost || state.cause === 'not-asked')) {
      void noteWslMoveStateLost(distro, state.stateLost === true)
    }
  }
}

/** On load too: a move an older build stopped is never tried again, so nothing else would tell. */
export function holdOnlineForStoppedMoves(
  store: WslMoveOrchestratorStore
): WslMoveOrchestratorStore {
  // A damaged file was set aside, and which distros to park isn't known yet.
  let listing = false
  return {
    load: () => {
      const loaded = store.load()
      const unread = loaded.kind === 'readable' ? [...loaded.unknownKeys] : []
      const distros = unread.map((key) => key.slice(wslMoveJournalKey('').length))
      listing = loaded.kind === 'readable' && loaded.holdDistrosOnceListed === true
      void noteWslMovesRead(loaded.kind === 'unreadable' || listing ? 'all' : new Set(distros))
      if (loaded.kind === 'readable') {
        noteStoppedMoves(loaded.records)
      }
      return loaded
    },
    save: (records, holdDistrosOnceListed) => {
      noteStoppedMoves(records)
      if (listing && !holdDistrosOnceListed) {
        listing = false
        void noteWslMovesRead(new Set())
      }
      store.save(records, holdDistrosOnceListed)
    }
  }
}
