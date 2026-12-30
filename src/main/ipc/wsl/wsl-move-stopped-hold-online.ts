/** A WSL host that is up but can't take its distro's move keeps the bridge online, as a failed setup does. */
import type { WslMoveStoppedReason } from '#shared/remote-runtime/wsl-hosts/wsl-bridge-hold-reason'
import type { WslMoveBlocker, WslMoveBlockerKind } from '#shared/wsl-move/wsl-move-driver-types'
import {
  type WslBridgeHoldDetails,
  wslMoveUnverifiableReasons
} from '#shared/wsl-move/wsl-move-unverifiable-reason'
import { wslMoveJournalKey } from '#shared/wsl-move/wsl-move-cutover'
import type {
  WslMoveOrchestratorRecord,
  WslMoveOrchestratorState
} from '#shared/wsl-move/wsl-move-orchestrator-types'
import { wslMoveOrchestratorAnswerOf } from '#shared/wsl-move/wsl-move-orchestrator-answer'
import {
  WSL_MOVE_ORCHESTRATOR_MAX_ATTEMPTS,
  WSL_MOVE_ORCHESTRATOR_UNCOUNTED_WAIT_HOLDS,
  WSL_MOVE_WINDOW_UNAVAILABLE
} from '../../persistence/moving-wsl-projects/orchestration/wsl-move-orchestrator-failures'
import { wslMoveKeepsFailing } from '../../persistence/moving-wsl-projects/orchestration/wsl-move-orchestrator-failing'
import { HOST_NOT_WSL_LAUNCHED } from '../../persistence/moving-wsl-projects/orchestration/wsl-move-orchestrator-outcome'
import {
  readSavedWslMoveOrchestrator,
  type WslMoveOrchestratorStore
} from '../../persistence/moving-wsl-projects/orchestration/wsl-move-orchestrator-store'
import {
  noteWslMoveLeftToUser,
  noteWslMoveNotFailing,
  noteWslMoveOpenWork,
  noteWslMovesRead,
  noteWslMoveStateLost,
  noteWslMoveStopped
} from '../../wsl/host-lifecycle/wsl-host-setup-failures'

/** Null for what the user chose, and for what still goes on by itself. */
export function wslMoveStoppedReason(
  record: Pick<WslMoveOrchestratorRecord, 'state' | 'failing' | 'attempts'>
): WslMoveStoppedReason | null {
  const stopped = stoppedStateReason(record.state)
  if (stopped) {
    return stopped
  }
  const { kind } = record.state
  const tries = kind === 'backoff' || kind === 'waiting-for-host' || kind === 'pending'
  if (tries && record.attempts >= WSL_MOVE_ORCHESTRATOR_MAX_ATTEMPTS) {
    return 'attempts_exhausted'
  }
  return tries && wslMoveKeepsFailing(record) ? 'keeps_failing' : null
}

const BLOCKED: Record<WslMoveBlockerKind, WslMoveStoppedReason> = {
  'agent-working': 'blocked_agent_working',
  'process-running': 'blocked_process_running',
  'automation-running': 'blocked_automation_running',
  'dispatch-running': 'blocked_dispatch_running',
  'agent-not-resumable': 'blocked_agent_not_resumable',
  unverifiable: 'blocked_unverifiable',
  'scrollback-too-large': 'blocked_scrollback_too_large'
}

function blockedReasons({ kind, ids, waitingIds = [] }: WslMoveBlocker): WslMoveStoppedReason[] {
  return [
    ...(kind === 'agent-working' && waitingIds.length > 0
      ? ['blocked_agent_waiting' as const]
      : []),
    ...(waitingIds.length < ids.length ? [BLOCKED[kind]] : [])
  ]
}

/** Why open work holds the bridge online; none for a terminal that is still starting. */
export function wslMoveOpenWorkReasons(
  blockers: readonly WslMoveBlocker[]
): WslMoveStoppedReason[] {
  return [...new Set(lastingBlockers(blockers).flatMap(blockedReasons))]
}

export function wslMoveOpenWorkDetails(blockers: readonly WslMoveBlocker[]): WslBridgeHoldDetails {
  return { unverifiable: wslMoveUnverifiableReasons(lastingBlockers(blockers)) }
}

/** Only Wait is offered for a terminal that is still starting. */
const lastingBlockers = (blockers: readonly WslMoveBlocker[]): WslMoveBlocker[] =>
  blockers.filter(({ actions }) => actions.some((action) => action !== 'wait'))

/**
 * Orca doesn't try this distro until the user acts: they answered its prompt or removed its host, a
 * Remove is unfinished, or another distro took its name.
 */
export function wslMoveIsLeftToUser(record: WslMoveOrchestratorRecord): boolean {
  const { state } = record
  return (
    state.kind === 'distro-replaced' ||
    (state.kind === 'parked' &&
      (state.reason === 'declined' || state.reason === 'removal-pending')) ||
    (!record.userAsked && wslMoveOrchestratorAnswerOf(record) !== undefined)
  )
}

function stoppedStateReason(state: WslMoveOrchestratorState): WslMoveStoppedReason | null {
  if (state.kind === 'backoff') {
    if (
      state.reason === WSL_MOVE_WINDOW_UNAVAILABLE &&
      (state.waits ?? 0) >= WSL_MOVE_ORCHESTRATOR_UNCOUNTED_WAIT_HOLDS
    ) {
      return 'window_unavailable'
    }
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

/** At launch, before the window restores a project: the orchestrator reads its records only later. */
export async function noteSavedStoppedMoves(userDataPath: string): Promise<void> {
  const saved = await readSavedWslMoveOrchestrator(userDataPath)
  if (saved?.missing) {
    // A damaged file may be set aside with none in its place: only the orchestrator ends that hold.
    return
  }
  const known = saved && !saved.holdDistrosOnceListed
  await noteWslMovesRead(known ? distrosOf(saved.unknownKeys) : 'all')
  noteStoppedMoves(saved?.records ?? [])
}

const distrosOf = (journalKeys: readonly string[]): ReadonlySet<string> =>
  new Set(journalKeys.map((key) => key.slice(wslMoveJournalKey('').length)))

function noteStoppedMoves(records: Iterable<WslMoveOrchestratorRecord>): void {
  for (const record of records) {
    const isLeftToUser = wslMoveIsLeftToUser(record)
    const reason = wslMoveStoppedReason(record)
    if (reason && !(isLeftToUser && reason === 'window_unavailable')) {
      void noteWslMoveStopped(record.distro, reason)
    }
    if (record.failing?.passed) {
      void noteWslMoveNotFailing(record.distro)
    }
    const { distro, state } = record
    if (isLeftToUser) {
      void noteWslMoveLeftToUser(distro)
    } else if (state.kind === 'deferred') {
      const reasons = wslMoveOpenWorkReasons(state.blockers)
      if (reasons.length > 0) {
        void noteWslMoveOpenWork(distro, reasons, false, wslMoveOpenWorkDetails(state.blockers))
      }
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
  let unread: string[] = []
  return {
    load: () => {
      const loaded = store.load()
      unread = loaded.kind === 'readable' ? [...loaded.unknownKeys] : []
      listing = loaded.kind === 'readable' && loaded.holdDistrosOnceListed === true
      void noteWslMovesRead(loaded.kind === 'unreadable' || listing ? 'all' : distrosOf(unread))
      if (loaded.kind === 'readable') {
        noteStoppedMoves(loaded.records.values())
      }
      return loaded
    },
    save: (records, holdDistrosOnceListed) => {
      noteStoppedMoves(records.values())
      if (listing && !holdDistrosOnceListed) {
        listing = false
        void noteWslMovesRead(distrosOf(unread))
      }
      store.save(records, holdDistrosOnceListed)
    }
  }
}
