/** The user's Move to the host of a replaced distro: the old moves are released before anything moves. */
import { sliceAtCodeUnitLimit } from '../../../../shared/text/surrogate-safe-text-slice'
import type {
  WslMoveNewHostFailure,
  WslMoveOrchestratorRecord
} from '../../../../shared/wsl-move/wsl-move-orchestrator-types'
import type { WslMoveNewHostRelease } from '../cutover-recovery/wsl-move-new-host-release'
import {
  applyWslMoveNewHostAccepted,
  applyWslMoveNewHostRefused,
  applyWslMoveNewHostReleased
} from './wsl-move-orchestrator-external-transitions'
import { withWslMoveOrchestratorState } from './wsl-move-orchestrator-record-state'
import type { WslMoveFinishedMove } from '../quiescence/wsl-move-moved-distro-check'
import type { WslMoveOrchestratorStepContext } from './wsl-move-orchestrator-step'

/** The record to go on with; null when the step ends here. */
export async function releaseOldMovesForNewHost(
  {
    ports,
    record,
    changedUnder,
    commit
  }: Pick<WslMoveOrchestratorStepContext, 'ports' | 'record' | 'changedUnder' | 'commit'>,
  distro: string,
  finished: WslMoveFinishedMove | null
): Promise<WslMoveOrchestratorRecord | null> {
  const release = await ports
    .releaseForNewHost(distro)
    .catch((error: unknown): WslMoveNewHostRelease => ({
      kind: 'failed',
      detail: error instanceof Error ? error.message : 'release_failed'
    }))
  if (changedUnder(record)) {
    // The user chose meanwhile: what the release turned off here must not stay off unseen.
    if (release.kind === 'released') {
      await ports.turnOnRetakeAutomations(release.automations).catch(() => {})
    }
    return null
  }
  if (release.kind === 'held') {
    if (!finished) {
      // Nothing moved into the old distro: its host now names the new one, so the first move goes on.
      return record
    }
    const { distroGuid, left } = release
    const { migrationId } = finished
    // A copy with the old projects: the same click moves those still on Windows. A distro that
    // lacks their folders may lack the others' too, so there each move is the user's own.
    const goesOn = !left.some(({ folder }) => folder === 'missing')
    // Still the user's ask while it goes on, so a move that must wait for busy work starts later.
    const accepted = commit(
      applyWslMoveNewHostAccepted(
        record,
        { migrationId, distroGuid },
        left,
        goesOn ? { kind: 'pending' } : { kind: 'done', migrationId },
        ports.now()
      )
    )
    return goesOn ? accepted : null
  }
  if (release.kind !== 'released') {
    commit(applyWslMoveNewHostRefused(record, newHostRefusal(release), ports.now()))
    return null
  }
  return commit(applyWslMoveNewHostReleased(record, release, ports.now()))
}

/** An accepted host with nothing more to take: its finished move is done, as before the click. */
export function settledOnNewHost(
  record: WslMoveOrchestratorRecord,
  finished: WslMoveFinishedMove | null,
  now: number
): WslMoveOrchestratorRecord {
  return finished &&
    record.state.kind === 'idle' &&
    record.acceptedDistro?.migrationId === finished.migrationId
    ? withWslMoveOrchestratorState(record, { kind: 'done', migrationId: finished.migrationId }, now)
    : record
}

const FAILURES: Record<string, WslMoveNewHostFailure> = {
  folders_unreadable: 'folders-unreadable',
  registry_unreadable: 'registry-unreadable',
  move_running: 'move-running',
  window_not_saved: 'window-not-saved'
}

/** What the offer says after the user's Move could not use the new host; never nothing. */
function newHostRefusal(
  release: Exclude<WslMoveNewHostRelease, { kind: 'held' | 'released' }>
): { unreachable: true } | { error: string } | { failed: WslMoveNewHostFailure } {
  if (release.kind === 'unreachable') {
    return { unreachable: true }
  }
  // Truncated: a connect error can carry a long remote detail, cut between code points.
  const detail = release.kind === 'connect-failed' ? release.message : release.detail
  const failed = release.kind === 'failed' ? FAILURES[release.detail] : undefined
  return failed ? { failed } : { error: sliceAtCodeUnitLimit(detail, 2_000) }
}
