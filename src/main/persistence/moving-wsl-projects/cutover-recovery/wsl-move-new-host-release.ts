/**
 * R38 Move to a replaced distro's host, step one. The finished moves into the old distro are
 * dropped from the journal (no bridge bring-back: nothing is stopped or reopened here), so the
 * projects the new host lacks plan as new again. A host that already holds every moved project
 * (a backup restored with its host) keeps the journal: nothing needs to move.
 */
import {
  WSL_MOVE_CUTOVER_PHASES,
  wslMoveJournalKey,
  type WslMoveCutover
} from '../../../../shared/wsl-move/wsl-move-cutover'
import type { WslMoveHostHolding } from '../manifest-scope/wsl-move-delta-plan'
import { beginWslMoveUndoRun, isWslMoveRunning } from '../orchestration/wsl-move-running-moves'
import { listWslMoveCutoverChain, removeCommittedWslMoveCutover } from './wsl-move-cutover-journal'
import { wslMoveRowKey, wslMoveScopeRefs } from './wsl-move-retained-source'

export type WslMoveNewHostRelease =
  /** The new host holds every moved project; `distroGuid` is the new distro's, when known. */
  | { kind: 'held'; distroGuid?: string }
  /** The moves are dropped and the window reloaded: their projects can move again. */
  | { kind: 'released' }
  | { kind: 'failed'; detail: string }

export type WslMoveNewHostReleasePorts = {
  /** Connects the distro's host as the user's act; null when it has none. */
  readHost: () => Promise<{ holding: WslMoveHostHolding; distroGuid?: string } | null>
  /** Holds window saves and reloads it, so a stale window never writes the dropped moves back. */
  reloadWindow: () => Promise<void>
}

const COMMITTED_FROM = WSL_MOVE_CUTOVER_PHASES.indexOf('destination-committed')

export async function releaseWslMovesForNewHost(
  userDataPath: string,
  distro: string,
  ports: WslMoveNewHostReleasePorts
): Promise<WslMoveNewHostRelease> {
  if (isWslMoveRunning(distro)) {
    return { kind: 'failed', detail: 'move_running' }
  }
  const committed = (): WslMoveCutover[] =>
    listWslMoveCutoverChain(userDataPath, wslMoveJournalKey(distro)).filter(
      (move) => WSL_MOVE_CUTOVER_PHASES.indexOf(move.phase) >= COMMITTED_FROM
    )
  const host = await ports.readHost()
  if (!host) {
    return { kind: 'failed', detail: 'host_unavailable' }
  }
  const held = new Set([
    ...host.holding.repoIds.map((id) => wslMoveRowKey({ kind: 'repo', id })),
    ...host.holding.folderWorkspaceIds.map((id) => wslMoveRowKey({ kind: 'folder', id }))
  ])
  const moves = committed()
  if (moves.flatMap(wslMoveScopeRefs).every((ref) => held.has(wslMoveRowKey(ref)))) {
    return { kind: 'held', ...(host.distroGuid ? { distroGuid: host.distroGuid } : {}) }
  }
  // Held from here, so no dialog move or preview claims the distro mid-release.
  const endRun = beginWslMoveUndoRun(distro)
  try {
    // Re-read after the host connect: a move may have finished meanwhile.
    for (const move of committed().toReversed()) {
      removeCommittedWslMoveCutover(userDataPath, move.migrationId)
    }
  } catch (error) {
    return { kind: 'failed', detail: error instanceof Error ? error.message : 'release_failed' }
  } finally {
    endRun()
  }
  await ports.reloadWindow()
  return { kind: 'released' }
}
