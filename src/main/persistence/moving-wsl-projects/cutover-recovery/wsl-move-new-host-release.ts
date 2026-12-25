/**
 * Move to a replaced distro's host, step one. The host first takes the distro's new registry
 * GUID, so what it holds is accepted under it and the re-take journals it. Then each finished move
 * gives back, newest first, the projects the new host lacks, that still have a row here, and whose
 * folder the new distro has: those plan as new again. A move all of whose projects go is dropped
 * once it is the newest. A project the host holds stays fenced (no duplicate row), one with no row
 * stays journaled (its moved chats keep their record) and is named with Add on host, never added
 * silently. Every project left journaled that the host lacks is named to the user. Nothing is
 * stopped or reopened here, and no automation turns back on: there is no bridge bring-back.
 */
import { getAutomationRunRepoId } from '../../../../shared/automations/history/automation-run-identity'
import {
  WSL_MOVE_CUTOVER_PHASES,
  isWslMoveCutoverFinished,
  wslMoveJournalKey,
  type WslMoveCutover
} from '../../../../shared/wsl-move/wsl-move-cutover'
import type { WslMoveNewDistroProject } from '../../../../shared/wsl-move/wsl-move-orchestrator-types'
import { errorMessage } from '../../../../shared/errors/error-message'
import type { WslDistroRegistration } from '../../../wsl/discovery/wsl-distro-registry-id'
import type { WslMoveHostHolding } from '../manifest-scope/wsl-move-delta-plan'
import { beginWslMoveUndoRun, isWslMoveRunning } from '../orchestration/wsl-move-running-moves'
import { listWslMoveCutoverChain, removeCommittedWslMoveCutover } from './wsl-move-cutover-journal'
import { releaseWslMoveCutoverProjects } from './wsl-move-released-projects'
import { wslMoveRowKey, wslMoveScopeRefs, type WslMoveRowRef } from './wsl-move-retained-source'

export type WslMoveNewHostRelease =
  /**
   * Nothing to re-take: the moves stand, accepted under the distro's new GUID. `left`: moved
   * projects still journaled that the new distro's host lacks.
   */
  | { kind: 'held'; distroGuid: string; left: WslMoveNewDistroProject[] }
  /**
   * Projects were given back (whole moves dropped) and the window reloaded: they can move again.
   * `remaining`: the newest move still journaled, which the new GUID now stands for.
   */
  | {
      kind: 'released'
      distroGuid: string
      remaining: string | null
      left: WslMoveNewDistroProject[]
      /**
       * The moves turned these off here for the projects given back. They stay off until the
       * re-take really starts, so a re-take that never starts leaves nothing running here.
       */
      automations: string[]
    }
  /** The distro is not running; nothing here starts it. */
  | { kind: 'unreachable' }
  /** The running distro's host would not connect; `message` says why. */
  | { kind: 'connect-failed'; message: string }
  | { kind: 'failed'; detail: string }
  /** The reload would lose these files' unsaved text; none named: a window did not save in time. */
  | { kind: 'unsaved-text'; files: string[] }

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
  /** The windows save (null: all of it) and take no more input, while the moves still guard the projects' saved state. */
  lockWindow: () => Promise<{ unkeptFiles: string[] } | null>
  /** Nothing was given back after all. */
  unlockWindow: () => void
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

/**
 * What the move turned off here for the projects it gives back: all of it for a whole move, less
 * those of repos an earlier Move gave back; otherwise only the given repos' own.
 */
function turnedOffFor(move: WslMoveCutover, refs: readonly WslMoveRowRef[], whole: boolean) {
  const repoIds = new Set(refs.flatMap((ref) => (ref.kind === 'repo' ? [ref.id] : [])))
  const earlier = new Set(move.released?.repoIds)
  const repoOf = new Map(
    (move.manifest.payload.dormantState?.automations ?? []).map((row) => [
      row.id,
      getAutomationRunRepoId(row)
    ])
  )
  return (move.automationsToReenable ?? []).filter((id) => {
    const repoId = repoOf.get(id)
    return whole
      ? repoId === undefined || !earlier.has(repoId)
      : repoId !== undefined && repoIds.has(repoId)
  })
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
      message: errorMessage(error)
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
  const retakable = (move: WslMoveCutover): WslMoveRowRef[] =>
    wslMoveScopeRefs(move).filter((ref) => {
      const key = wslMoveRowKey(ref)
      const project = lacked.get(key)
      return !held.has(key) && rows.has(key) && project !== undefined && present.has(project.path)
    })
  const newest = (): WslMoveCutover | undefined => committed().at(-1)
  // Named from the moves still journaled, so a released project is never named.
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
  let changed = 0
  const automations: string[] = []
  let failure: string | null = null
  // Held from here, so no dialog move or preview claims the distro mid-release.
  const endRun = beginWslMoveUndoRun(distro)
  try {
    if (
      committed().some((move) => retakable(move).length > 0 || wslMoveScopeRefs(move).length === 0)
    ) {
      const lost = await ports.lockWindow()
      if (lost) {
        ports.unlockWindow()
        return { kind: 'unsaved-text', files: lost.unkeptFiles }
      }
    }
    for (const move of committed().toReversed()) {
      const refs = retakable(move)
      // Re-read: only the newest move goes whole, and one may have finished since the host connect.
      // A move an earlier Move emptied goes too, once it is the newest.
      if (
        refs.length === wslMoveScopeRefs(move).length &&
        newest()?.migrationId === move.migrationId
      ) {
        removeCommittedWslMoveCutover(userDataPath, move.migrationId)
        automations.push(...turnedOffFor(move, refs, true))
      } else if (refs.length > 0 && isWslMoveCutoverFinished(move)) {
        releaseWslMoveCutoverProjects(userDataPath, move.migrationId, refs)
        automations.push(...turnedOffFor(move, refs, false))
      } else {
        continue
      }
      changed++
    }
  } catch (error) {
    failure = error instanceof Error ? error.message : 'release_failed'
  } finally {
    endRun()
  }
  if (changed === 0) {
    ports.unlockWindow()
    return failure
      ? { kind: 'failed', detail: failure }
      : { kind: 'held', distroGuid, left: left() }
  }
  // No wait before this: once a move's record is gone, a window's save could change the kept state.
  await ports.reloadWindow()
  return {
    kind: 'released',
    distroGuid,
    remaining: newest()?.migrationId ?? null,
    left: left(),
    automations: [...new Set(automations)]
  }
}
