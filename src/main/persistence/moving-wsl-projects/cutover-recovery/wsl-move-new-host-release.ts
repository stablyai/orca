/**
 * R38 Move to a replaced distro's host, step one. The host first takes the distro's new registry
 * GUID, so what it holds is accepted under it and the re-take journals it. Then finished moves are
 * dropped newest-first while the newest one only carries projects the new host lacks, that still
 * have a row here, and whose folder the new distro has: those plan as new again. A project the
 * host holds stays fenced (no duplicate row), one with no row stays journaled (its moved chats
 * keep their record). Every project left journaled that the host lacks is named to the user: one
 * whose folder is gone, and one whose folder is there but whose move could not be released.
 * Nothing is stopped or reopened here: there is no bridge bring-back.
 */
import {
  WSL_MOVE_CUTOVER_PHASES,
  wslMoveJournalKey,
  type WslMoveCutover
} from '../../../../shared/wsl-move/wsl-move-cutover'
import type { WslMoveNewDistroProject } from '../../../../shared/wsl-move/wsl-move-orchestrator-types'
import type { WslDistroRegistration } from '../../../wsl/discovery/wsl-distro-registry-id'
import type { WslMoveHostHolding } from '../manifest-scope/wsl-move-delta-plan'
import { beginWslMoveUndoRun, isWslMoveRunning } from '../orchestration/wsl-move-running-moves'
import { listWslMoveCutoverChain, removeCommittedWslMoveCutover } from './wsl-move-cutover-journal'
import { runWslMoveHostAutomationsExclusive } from './wsl-move-host-automations-lock'
import { wslMoveRowKey, wslMoveScopeRefs, type WslMoveRowRef } from './wsl-move-retained-source'
import {
  applyWslMoveAutomationStatesHere,
  wslMoveAutomationsOnBeforeMove,
  type WslMoveHostAutomationPorts
} from './wsl-move-undo-host-automations'

export type WslMoveNewHostRelease =
  /**
   * Nothing to re-take: the moves stand, accepted under the distro's new GUID. `left`: moved
   * projects still journaled that the new distro's host lacks.
   */
  | { kind: 'held'; distroGuid: string; left: WslMoveNewDistroProject[] }
  /**
   * The newest moves are dropped and the window reloaded: their projects can move again.
   * `remaining`: the newest move still journaled, which the new GUID now stands for.
   */
  | {
      kind: 'released'
      distroGuid: string
      remaining: string | null
      left: WslMoveNewDistroProject[]
    }
  /** The distro is not running; nothing here starts it. */
  | { kind: 'unreachable' }
  /** The running distro's host would not connect; `message` says why. */
  | { kind: 'connect-failed'; message: string }
  | { kind: 'failed'; detail: string }

export type WslMoveNewHostReleasePorts = {
  /** Connects the distro's host without booting it; throws when a running one won't connect. */
  readHost: () => Promise<{ environmentId: string; holding: WslMoveHostHolding } | 'stopped' | null>
  readRegistrations: () => Promise<readonly WslDistroRegistration[] | null>
  /** Which of these Linux paths exist in the running distro; throws when it cannot tell. */
  foldersPresent: (environmentId: string, paths: readonly string[]) => Promise<ReadonlySet<string>>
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

/** Each moved project the host lacks, with its Linux path and name, from its newest move. */
function lackedProjects(
  moves: readonly WslMoveCutover[],
  held: ReadonlySet<string>
): Map<string, { ref: WslMoveRowRef; path: string; name: string }> {
  const lacked = new Map<string, { ref: WslMoveRowRef; path: string; name: string }>()
  for (const move of moves) {
    const { repositories, folderWorkspaces } = move.manifest.payload
    for (const ref of wslMoveScopeRefs(move)) {
      const key = wslMoveRowKey(ref)
      const row =
        ref.kind === 'repo'
          ? repositories.find((entry) => entry.id === ref.id)
          : folderWorkspaces.find((entry) => entry.id === ref.id)
      if (held.has(key) || !row) {
        continue
      }
      // Manifest paths are already Linux paths.
      lacked.set(
        key,
        'folderPath' in row
          ? { ref, path: row.folderPath, name: row.name }
          : { ref, path: row.path, name: row.displayName }
      )
    }
  }
  return lacked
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
  const held = new Set([
    ...host.holding.repoIds.map((id) => wslMoveRowKey({ kind: 'repo', id })),
    ...host.holding.folderWorkspaceIds.map((id) => wslMoveRowKey({ kind: 'folder', id }))
  ])
  const lacked = lackedProjects(committed(), held)
  let present: ReadonlySet<string>
  try {
    present = await ports.foldersPresent(
      host.environmentId,
      [...lacked.values()].map(({ path }) => path)
    )
  } catch {
    return { kind: 'failed', detail: 'folders_unreadable' }
  }
  await ports.adoptDistroGuid(host.environmentId, distroGuid)
  const rows = ports.localRowKeys()
  // Only a project whose folder the new distro has may plan as new: anything else is a dead row.
  const retakable = (move: WslMoveCutover): boolean =>
    wslMoveScopeRefs(move).every((ref) => {
      const key = wslMoveRowKey(ref)
      const project = lacked.get(key)
      return !held.has(key) && rows.has(key) && project !== undefined && present.has(project.path)
    })
  const newest = (): WslMoveCutover | undefined => committed().at(-1)
  // Named from the moves still journaled, so a released move's projects are never named.
  const left = (): WslMoveNewDistroProject[] => {
    const journaled = new Set(
      committed().flatMap((move) => wslMoveScopeRefs(move).map(wslMoveRowKey))
    )
    return [...lacked.entries()]
      .filter(([key]) => journaled.has(key))
      .map(([, { ref, path, name }]) => ({
        ...ref,
        name,
        path,
        folder: present.has(path) ? ('present' as const) : ('missing' as const)
      }))
  }
  const first = newest()
  if (!first || !retakable(first)) {
    return { kind: 'held', distroGuid, left: left() }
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
  return {
    kind: 'released',
    distroGuid,
    remaining: newest()?.migrationId ?? null,
    left: left()
  }
}
