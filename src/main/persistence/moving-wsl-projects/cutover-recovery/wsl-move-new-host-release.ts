/**
 * R38 Move to a replaced distro's host, step one. The host first takes the distro's new registry
 * GUID, so what it holds is accepted under it and the re-take journals it. Then finished moves are
 * dropped newest-first while the newest one only carries projects the new host lacks and that
 * still have a row here: those plan as new again. A project the host holds stays fenced (no
 * duplicate row), and one with no row stays journaled (its moved chats keep their record).
 * Nothing is stopped or reopened here: there is no bridge bring-back.
 */
import {
  WSL_MOVE_CUTOVER_PHASES,
  wslMoveJournalKey,
  type WslMoveCutover
} from '../../../../shared/wsl-move/wsl-move-cutover'
import type { WslDistroRegistration } from '../../../wsl/discovery/wsl-distro-registry-id'
import type { WslMoveHostHolding } from '../manifest-scope/wsl-move-delta-plan'
import { beginWslMoveUndoRun, isWslMoveRunning } from '../orchestration/wsl-move-running-moves'
import { listWslMoveCutoverChain, removeCommittedWslMoveCutover } from './wsl-move-cutover-journal'
import { runWslMoveHostAutomationsExclusive } from './wsl-move-host-automations-lock'
import { wslMoveRowKey, wslMoveScopeRefs } from './wsl-move-retained-source'
import {
  applyWslMoveAutomationStatesHere,
  wslMoveAutomationsOnBeforeMove,
  type WslMoveHostAutomationPorts
} from './wsl-move-undo-host-automations'

export type WslMoveNewHostRelease =
  /** Nothing to re-take: the moves stand, accepted under the distro's new GUID. */
  | { kind: 'held'; distroGuid: string }
  /** The newest moves are dropped and the window reloaded: their projects can move again. */
  | { kind: 'released' }
  /** The distro is not running; nothing here starts it. */
  | { kind: 'unreachable' }
  /** The running distro's host would not connect; `message` says why. */
  | { kind: 'connect-failed'; message: string }
  | { kind: 'failed'; detail: string }

export type WslMoveNewHostReleasePorts = {
  /** Connects the distro's host without booting it; throws when a running one won't connect. */
  readHost: () => Promise<{ environmentId: string; holding: WslMoveHostHolding } | 'stopped' | null>
  readRegistrations: () => Promise<readonly WslDistroRegistration[] | null>
  /** Records the GUID on the host, so the re-take's journal and the next launch connect use it. */
  adoptDistroGuid: (environmentId: string, distroGuid: string) => Promise<void>
  /** `wslMoveRowKey`s of the project rows this profile still has. */
  localRowKeys: () => ReadonlySet<string>
  /** The move turned its automations off here; a dropped move turns them back on, so they carry. */
  automationsHere: Pick<
    WslMoveHostAutomationPorts,
    'listHere' | 'setHere' | 'advanceHere' | 'flushHere'
  >
  /** Holds window saves and reloads it, so a stale window never writes the dropped moves back. */
  reloadWindow: () => Promise<void>
}

const COMMITTED_FROM = WSL_MOVE_CUTOVER_PHASES.indexOf('destination-committed')

/** The one registration under the distro's name; null when unreadable, missing or ambiguous. */
function registeredGuid(
  registrations: readonly WslDistroRegistration[] | null,
  distro: string
): string | null {
  const wanted = distro.trim().toLowerCase()
  const matches = registrations?.filter((entry) => entry.distro.toLowerCase() === wanted) ?? []
  return matches.length === 1 ? matches[0].id : null
}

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
  let host: Awaited<ReturnType<WslMoveNewHostReleasePorts['readHost']>>
  try {
    host = await ports.readHost()
  } catch (error) {
    return {
      kind: 'connect-failed',
      message: error instanceof Error ? error.message : String(error)
    }
  }
  if (!host || host === 'stopped') {
    return { kind: 'unreachable' }
  }
  const distroGuid = registeredGuid(await ports.readRegistrations(), distro)
  if (!distroGuid) {
    return { kind: 'failed', detail: 'registry_unreadable' }
  }
  await ports.adoptDistroGuid(host.environmentId, distroGuid)
  const held = new Set([
    ...host.holding.repoIds.map((id) => wslMoveRowKey({ kind: 'repo', id })),
    ...host.holding.folderWorkspaceIds.map((id) => wslMoveRowKey({ kind: 'folder', id }))
  ])
  const rows = ports.localRowKeys()
  const retakable = (move: WslMoveCutover): boolean =>
    wslMoveScopeRefs(move).every((ref) => {
      const key = wslMoveRowKey(ref)
      return !held.has(key) && rows.has(key)
    })
  const newest = (): WslMoveCutover | undefined => committed().at(-1)
  const first = newest()
  if (!first || !retakable(first)) {
    return { kind: 'held', distroGuid }
  }
  let released = 0
  let failure: string | null = null
  // Held from here, so no dialog move or preview claims the distro mid-release.
  const endRun = beginWslMoveUndoRun(distro)
  try {
    // Re-read each time: a move may have finished since the host connect.
    for (let move = newest(); move && retakable(move); move = newest()) {
      const current = move
      await runWslMoveHostAutomationsExclusive(async () => {
        const revert = await applyWslMoveAutomationStatesHere(
          ports.automationsHere,
          wslMoveAutomationsOnBeforeMove(current)
        )
        try {
          removeCommittedWslMoveCutover(userDataPath, current.migrationId)
        } catch (error) {
          await revert()
          throw error
        }
      })
      released++
    }
  } catch (error) {
    failure = error instanceof Error ? error.message : 'release_failed'
  } finally {
    endRun()
  }
  if (released === 0) {
    return { kind: 'failed', detail: failure ?? 'release_failed' }
  }
  await ports.reloadWindow()
  return { kind: 'released' }
}
