/**
 * What a move into a distro's host takes (mover design, sections 4.3 and 5): the first move takes
 * the selected projects; every later one is a delta move, a new journal record chained by
 * `supersedesMigrationId`, that takes only projects no earlier move of the distro took. One move
 * per distro is in flight at a time.
 *
 * A project an earlier move took and an older build has since changed is listed, not taken: the
 * host already holds it under the same ids and refuses a second copy, so the change stays in the
 * retained row (as SSH's delta does; see `planOrcadDeltaMove`). The same goes for a project the
 * host still holds after its move was dropped from the journal.
 */
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import type { OrcadMigrationManifest } from '#shared/orcad-migration/orcad-migration-manifest'
import { isOrcadMigrationLocalWslSource } from '#shared/orcad-migration/orcad-migration-source-kind'
import type { Repo } from '#shared/repository/repo-types'
import { normalizeRuntimePathForComparison } from '#shared/file-access/cross-platform-path'
import {
  isWslMoveCutoverFinished,
  wslMoveCutoverVersionFor,
  wslMoveJournalKey,
  type WslMoveCutover,
  type WslMoveFocusBeforePause,
  type WslMoveInitiator
} from '#shared/wsl-move/wsl-move-cutover'
import {
  wslMoveSourcePathToLinux,
  type WslMappedDrive,
  type WslMoveDriveFolder
} from '#shared/wsl-move/wsl-mapped-drive-paths'
import { writeWslMoveCutover } from '../cutover-recovery/wsl-move-cutover-journal'
import {
  wslMoveLocalRowIdentity,
  wslMoveRowKey,
  wslMoveTakenRowIdentity,
  type WslMoveRowRef
} from '../cutover-recovery/wsl-move-retained-source'
import {
  collectWslMoveScope,
  type WslMoveScope,
  type WslMoveScopeDrives,
  type WslMoveScopeState
} from './wsl-move-scope'
import { readWslMoveUntakenProjects, wslMoveRefsOf } from './wsl-move-untaken-projects'
import {
  wslMovePlannedDriveWorkspaces,
  type WslMoveStayingFolder,
  type WslMoveDriveWorkspaces
} from './wsl-move-drive-workspaces'
import { isLocalWslMoveRow } from '../quiescence/wsl-move-scope-guard'
import { wslMoveHostPathConflicts } from '#shared/wsl-move/wsl-move-host-path-conflicts'
import type { WslMovePathConflictWith } from '#shared/wsl-move/wsl-move-unverifiable-reason'

/** What the destination host holds now, read before planning: the journal alone can't say. */
export type WslMoveHostHolding = {
  repoIds: readonly string[]
  folderWorkspaceIds: readonly string[]
  /** Its own project groups. */
  projectGroupIds?: readonly string[]
  /** The highest source generation it has received for this distro; 0 for none. */
  highestGeneration: number
  /** Its own repositories' folders: a project whose folder is another one there stays here. */
  repos: readonly { id: string; path: string }[]
}

type WslMovePlanRefusal =
  /** Another move of this distro has not finished; it resumes or resets first. */
  | 'wsl_move_already_in_flight'
  /** Every selected project is already on the host, unchanged or not. */
  | 'wsl_move_nothing_new'

export type WslMovePlan = {
  distro: string
  journalKey: string
  /** The finished move this one extends; absent for the distro's first move. */
  supersedesMigrationId?: string
  /** A delta goes to the host the chain already uses. */
  destinationEnvironmentId?: string
  generation: number
  repoIds: string[]
  folderWorkspaceIds: string[]
  /** Groups the host already has: its copy stands, and a differing one sent along is refused. */
  hostProjectGroupIds?: readonly string[]
  /** Taken earlier, then changed by an older build: listed for the user, not moved again. */
  changed: WslMoveRowRef[]
  /** Taken earlier, and no longer in this profile; the host keeps its copy. */
  removed: WslMoveRowRef[]
  /** On the host with no move to show for it, e.g. after "Use on this computer again". */
  heldByHost: WslMoveRowRef[]
  refused: WslMoveScope['refused']
  /** Too much for one move with the others: they stay for the next one. */
  later?: WslMoveRowRef[]
  /** The drives mapped into the distro this plan read; journaled with the move. */
  mappedDrives?: WslMappedDrive[]
  /** The moving workspaces on a Windows drive; journaled with the move. */
  driveFolders?: WslMoveDriveFolder[]
  /** Workspace folders the host doesn't list; their rows stay here. */
  unmovedPaths?: string[]
  stayingFolders?: WslMoveStayingFolder[]
}

type WslMovePlanResult =
  | { outcome: 'ready'; plan: WslMovePlan }
  | {
      outcome: 'refused'
      code: WslMovePlanRefusal
      refused?: WslMoveScope['refused']
      heldByHost?: WslMoveRowRef[]
    }

/** Throws only when the journal cannot be read. */
export function planWslMove(
  userDataPath: string,
  state: WslMoveScopeState,
  distro: string,
  host: WslMoveHostHolding,
  /** The projects the user ticked; absent means the whole distro. */
  selection?: { repoIds: readonly string[]; folderWorkspaceIds: readonly string[] },
  drives: WslMoveScopeDrives = {},
  driveWorkspaces: WslMoveDriveWorkspaces = new Map(),
  /** `wslMoveRowKey`s of projects whose folder the distro lacks; they stay. */
  missingFolders: ReadonlySet<string> = new Set()
): WslMovePlanResult {
  const journalKey = wslMoveJournalKey(distro)
  const { head, taken, scope, untaken, ownedElsewhere } = readWslMoveUntakenProjects(
    userDataPath,
    state,
    distro,
    drives
  )
  if (head && !isWslMoveCutoverFinished(head)) {
    return { outcome: 'refused', code: 'wsl_move_already_in_flight' }
  }
  const held = new Set(wslMoveRefsOf(host).map(wslMoveRowKey))
  const selected = (ref: WslMoveRowRef): boolean =>
    !selection ||
    (ref.kind === 'repo' ? selection.repoIds : selection.folderWorkspaceIds).includes(ref.id)
  // Local rows only: the host's own row carries the same id.
  const rows = new Map<string, Repo | FolderWorkspace>()
  for (const repo of state.repos) {
    if (isLocalWslMoveRow(repo)) {
      rows.set(wslMoveRowKey({ kind: 'repo', id: repo.id }), repo)
    }
  }
  for (const folder of state.folderWorkspaces) {
    if (isLocalWslMoveRow(folder)) {
      rows.set(wslMoveRowKey({ kind: 'folder', id: folder.id }), folder)
    }
  }
  const inScope = new Set(wslMoveRefsOf(scope).map(wslMoveRowKey))
  // A taken row is judged under the mapping its move read, not today's.
  const ownerScopes = new Map<string, ReadonlySet<string>>()
  const inOwnerScope = (owner: Readonly<WslMoveCutover>, key: string): boolean => {
    if (!owner.mappedDrives?.length) {
      return inScope.has(key)
    }
    let keys = ownerScopes.get(owner.migrationId)
    if (!keys) {
      keys = new Set(
        wslMoveRefsOf(collectWslMoveScope(state, distro, { mappedDrives: owner.mappedDrives })).map(
          wslMoveRowKey
        )
      )
      ownerScopes.set(owner.migrationId, keys)
    }
    return keys.has(key)
  }
  const changed: WslMoveRowRef[] = [...ownedElsewhere]
  const heldByHost = untaken.filter((ref) => held.has(wslMoveRowKey(ref)))
  const wanted = untaken.filter((ref) => !held.has(wslMoveRowKey(ref)) && selected(ref))
  const fresh = wanted.filter((ref) => !missingFolders.has(wslMoveRowKey(ref)))
  const driveRefusalOf = (ref: WslMoveRowRef) => {
    const project = ref.kind === 'repo' ? driveWorkspaces.get(ref.id) : undefined
    return project && 'refusal' in project ? project.refusal : undefined
  }
  const hostPathOf = (repoId: string): string | null => {
    const row = rows.get(wslMoveRowKey({ kind: 'repo', id: repoId }))
    return row && 'path' in row
      ? wslMoveSourcePathToLinux(row.path, distro, drives.mappedDrives)
      : null
  }
  const conflictWith = (hostPath: string): WslMovePathConflictWith => {
    const folder = normalizeRuntimePathForComparison(hostPath)
    return host.repos.some(
      ({ id, path }) =>
        normalizeRuntimePathForComparison(path) === folder &&
        taken.has(wslMoveRowKey({ kind: 'repo', id }))
    )
      ? 'moved_by_this_orca'
      : 'other'
  }
  const movable = fresh.filter((ref) => !driveRefusalOf(ref))
  const conflicts = wslMoveHostPathConflicts(
    movable.flatMap((ref) => {
      const row = ref.kind === 'repo' ? rows.get(wslMoveRowKey(ref)) : undefined
      return row && 'path' in row ? [{ id: row.id, path: row.path }] : []
    }),
    host.repos,
    distro,
    drives.mappedDrives ?? []
  )
  const moving = movable.filter((ref) => ref.kind !== 'repo' || !conflicts.has(ref.id))
  const refused: WslMoveScope['refused'] = [
    ...scope.refused,
    ...wanted
      .filter((ref) => missingFolders.has(wslMoveRowKey(ref)))
      .map(({ kind, id }) => ({
        kind: kind === 'repo' ? ('repo' as const) : ('folder-workspace' as const),
        id,
        reason: 'folder-not-in-distro' as const
      })),
    ...fresh.flatMap((ref) => {
      const why = driveRefusalOf(ref)
      // The host reads the folder whatever its tabs do, so it can hold a project of its own there.
      const hostPath = why?.reason === 'outside-workspace-tabs' && hostPathOf(ref.id)
      return why
        ? [{ kind: 'repo' as const, id: ref.id, ...why, ...(hostPath ? { hostPath } : {}) }]
        : []
    }),
    ...[...conflicts].map(([id, reason]) => {
      const hostPath = reason === 'host-path-conflict' && hostPathOf(id)
      return {
        kind: 'repo' as const,
        id,
        reason,
        ...(hostPath ? { hostPath, conflictWith: conflictWith(hostPath) } : {})
      }
    })
  ]
  const removed: WslMoveRowRef[] = []
  for (const [key, { ref, owner }] of taken) {
    const row = rows.get(key)
    if (!row) {
      removed.push(ref)
    } else if (
      // Out of scope now (a path left the distro), or another identity.
      !inOwnerScope(owner, key) ||
      wslMoveTakenRowIdentity(owner, ref) !==
        wslMoveLocalRowIdentity(row, distro, owner.mappedDrives)
    ) {
      changed.push(ref)
    }
  }
  if (moving.length === 0) {
    // The reasons go along, or "already on the host" would hide why nothing can move.
    return { outcome: 'refused', code: 'wsl_move_nothing_new', refused, heldByHost }
  }
  const repoIds = moving.filter((ref) => ref.kind === 'repo').map((ref) => ref.id)
  return {
    outcome: 'ready',
    plan: {
      distro,
      journalKey,
      ...(head
        ? {
            supersedesMigrationId: head.migrationId,
            destinationEnvironmentId: head.destinationEnvironmentId
          }
        : {}),
      // Strictly increasing even past a dropped move, whose generation only the host remembers.
      generation: Math.max(head?.manifest.source.generation ?? 0, host.highestGeneration) + 1,
      repoIds,
      folderWorkspaceIds: moving.filter((ref) => ref.kind === 'folder').map((ref) => ref.id),
      ...(host.projectGroupIds?.length ? { hostProjectGroupIds: host.projectGroupIds } : {}),
      changed,
      removed,
      heldByHost,
      refused,
      mappedDrives: (drives.mappedDrives ?? []).map((drive) => ({ ...drive })),
      ...wslMovePlannedDriveWorkspaces(driveWorkspaces, repoIds)
    }
  }
}

// Duplicates fail: a doubled id could hide a row the manifest carries but the journal never fences.
const sameIds = (left: readonly string[], right: readonly string[]): boolean =>
  new Set(left).size === left.length &&
  new Set(right).size === right.length &&
  left.length === right.length &&
  new Set([...left, ...right]).size === left.length

/**
 * Journals a planned move at `prepared`. The manifest must be exactly the plan's scope, and the
 * journal refuses it if another move of the distro journaled or finished since the plan was made.
 */
export function journalWslMove(args: {
  userDataPath: string
  plan: WslMovePlan
  manifest: OrcadMigrationManifest
  destinationName: string
  /** Carried disabled; the host turns them back on after commit. */
  automationsToReenable?: readonly string[]
  initiator?: WslMoveInitiator
  /** The local focus before the pause; kept only when it named a workspace. */
  focusBeforePause?: WslMoveFocusBeforePause
  now?: () => Date
}): WslMoveCutover {
  const { plan, manifest } = args
  const { source, destinationEnvironmentId } = manifest
  if (
    !destinationEnvironmentId ||
    !isOrcadMigrationLocalWslSource(source) ||
    wslMoveJournalKey(source.distro) !== plan.journalKey ||
    source.generation !== plan.generation ||
    !sameIds(source.scopeRepoIds, plan.repoIds) ||
    !sameIds(source.scopeFolderWorkspaceIds, plan.folderWorkspaceIds) ||
    (plan.destinationEnvironmentId !== undefined &&
      destinationEnvironmentId !== plan.destinationEnvironmentId)
  ) {
    throw new Error('wsl_move_manifest_not_planned')
  }
  const timestamp = (args.now ?? (() => new Date()))().toISOString()
  const cutover: WslMoveCutover = {
    version: wslMoveCutoverVersionFor(plan.mappedDrives),
    migrationId: manifest.migrationId,
    phase: 'prepared',
    startedAt: timestamp,
    updatedAt: timestamp,
    destinationEnvironmentId,
    destinationName: args.destinationName,
    journalKey: plan.journalKey,
    manifestSha256: manifest.manifestSha256,
    provenExitedSessionIds: [],
    rewrittenStores: [],
    ...(plan.mappedDrives?.length ? { mappedDrives: plan.mappedDrives } : {}),
    ...(plan.driveFolders?.length ? { driveFolders: plan.driveFolders } : {}),
    ...(plan.unmovedPaths?.length ? { unmovedWorktreePaths: plan.unmovedPaths } : {}),
    ...(plan.supersedesMigrationId ? { supersedesMigrationId: plan.supersedesMigrationId } : {}),
    ...(args.automationsToReenable?.length
      ? { automationsToReenable: [...args.automationsToReenable] }
      : {}),
    ...(args.initiator ? { initiator: args.initiator } : {}),
    ...(args.focusBeforePause?.activeWorktreeId || args.focusBeforePause?.activeWorkspaceKey
      ? { focusBeforePause: args.focusBeforePause }
      : {}),
    manifest: { ...manifest, source }
  }
  // The journal re-checks under its own read: one in-flight move, extending the current head.
  writeWslMoveCutover(args.userDataPath, cutover)
  return cutover
}
