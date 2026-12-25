/**
 * A finished move's retained local rows leave once the move has stayed `retained` for the
 * grace period and its host has itself listed the project. Only the row goes. Its chats, sessions,
 * worktree metadata and lineage stay keyed by the same id, where the moved-chat record finds them,
 * and the journal keeps the move. A same-id row of any other host is never touched.
 */
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import type {
  HostCatalogAnswerStamp,
  HostRepoCatalogSnapshot
} from '../../../../shared/execution-host/host-repo-catalog-snapshot'
import type { PersistedState } from '../../../../shared/orca-profiles/persisted-state-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { WslMoveCutover } from '../../../../shared/wsl-move/wsl-move-cutover'
import {
  wslMoveJournalKey,
  wslMoveRewriteDrives
} from '../../../../shared/wsl-move/wsl-move-cutover'
import { isLocalWslMoveRow, wslMoveHostDistro } from '../quiescence/wsl-move-scope-guard'
import {
  canProveRepoIdsNotWslMoved,
  isRecordedWslMovedFolder,
  isRecordedWslMovedRepo
} from '../desktop-state/wsl-moved-chat-record-lookup'
import { wslMoveRowKey, wslMoveScopeRefs, type WslMoveRowRef } from './wsl-move-retained-source'
import { applyProjectHostSetupCompatibilityState } from '../../tracking-repos/project-host-compatibility'
import { getRepoRoutingConnectionId } from '../../../../shared/execution-host/execution-host'

/** Per move, counted in the `retained` phase. */
export const WSL_MOVED_ROW_PURGE_GRACE_MS = 14 * 24 * 60 * 60 * 1000

export type WslMovedRowPurgeHost = {
  environmentId: string
  distro: string
  /** The registration GUID the environment holds now; a replaced distro's adoption changes it. */
  distroId: string | null
  snapshot: HostRepoCatalogSnapshot
}

export type WslMovedRowPurgeInput = {
  cutovers: readonly Readonly<WslMoveCutover>[]
  repos: readonly Repo[]
  folderWorkspaces: readonly FolderWorkspace[]
  /** Saved WSL hosts with the catalog each last answered itself; never asked here. */
  hosts: readonly WslMovedRowPurgeHost[]
  /** Journal keys of distros replaced, gone or awaiting a re-take: their saved answers may be stale. */
  unsettledDistroKeys: ReadonlySet<string>
  /** The GUID a replaced distro's host was accepted under, by the move it holds. */
  acceptedDistroGuids: ReadonlyMap<string, string>
  now: number
}

// Linux paths are case-sensitive, so only repeated and trailing slashes are folded.
function samePosixPath(left: string, right: string): boolean {
  const fold = (path: string) => path.replace(/\/+/g, '/').replace(/(.)\/$/, '$1')
  return fold(left) === fold(right)
}

/** Why a retained local row stays, or `eligible`; the planner purges only `eligible` rows. */
export type WslMovedRowPurgeVerdict =
  | 'eligible'
  | 'not_held'
  | 'grace'
  | 'unsettled'
  | 'mapped_drive'
  | 'folder'
  | 'stayed_workspace'
  | 'unrecorded'
  | 'no_guid'
  | 'no_fresh_answer'

/**
 * The answer came from the move's distro as it is registered now, and after the move last changed:
 * a stale catalog from a replaced or re-imported distro proves nothing.
 */
function isCurrentAnswer(
  stamp: HostCatalogAnswerStamp | undefined,
  host: WslMovedRowPurgeHost,
  owner: Readonly<WslMoveCutover>,
  movedGuid: string
): boolean {
  return (
    !!stamp &&
    !!stamp.runtimeId &&
    !!host.distroId &&
    stamp.distroId === host.distroId &&
    movedGuid.toLowerCase().replace(/[{}]/g, '') === host.distroId &&
    Date.parse(stamp.at) >= Date.parse(owner.updatedAt)
  )
}

/** The move's current host itself listed the project at the folder the move took it to. */
function hostListsProject(
  host: WslMovedRowPurgeHost,
  owner: Readonly<WslMoveCutover>,
  ref: WslMoveRowRef,
  movedGuid: string
): boolean {
  const { payload } = owner.manifest
  const { snapshot } = host
  if (ref.kind === 'repo') {
    const taken = payload.repositories.find((entry) => entry.id === ref.id)
    return (
      !!taken &&
      isCurrentAnswer(snapshot.reposAnswered, host, owner, movedGuid) &&
      snapshot.repos.some(
        (repo) =>
          repo.id === ref.id &&
          !getRepoRoutingConnectionId(repo) &&
          samePosixPath(repo.path, taken.path)
      )
    )
  }
  const taken = payload.folderWorkspaces.find((entry) => entry.id === ref.id)
  return (
    !!taken &&
    isCurrentAnswer(snapshot.folderWorkspacesAnswered, host, owner, movedGuid) &&
    (snapshot.folderWorkspaces ?? []).some(
      (folder) =>
        folder.id === ref.id &&
        !folder.connectionId &&
        samePosixPath(folder.folderPath, taken.folderPath)
    )
  )
}

/**
 * Each retained local row's verdict; null while the record or fence is unprovable, when nothing is purged.
 * A row is eligible only if it is one its newest retained move still holds, unchanged since (its
 * mark has no `sourceChangedAt`), past the grace, in the readable record and fence, and listed by
 * that move's own host. `released` alone never counts: an older build may strip it, so the host's
 * own listing is what proves the project is there.
 */
export function wslMovedRowPurgeVerdicts(
  input: WslMovedRowPurgeInput
): { ref: WslMoveRowRef; verdict: WslMovedRowPurgeVerdict }[] | null {
  if (!canProveRepoIdsNotWslMoved()) {
    return null
  }
  const byId = new Map(input.cutovers.map((cutover) => [cutover.migrationId, cutover]))
  const verdictOf = (ref: WslMoveRowRef, row: Repo | FolderWorkspace): WslMovedRowPurgeVerdict => {
    const mark = row.orcadRetained
    const owner = mark && !mark.sourceChangedAt ? byId.get(mark.migrationId) : undefined
    const { distro } = owner?.manifest.source ?? {}
    if (
      !owner ||
      !distro ||
      owner.phase !== 'retained' ||
      !wslMoveScopeRefs(owner).some((scoped) => wslMoveRowKey(scoped) === wslMoveRowKey(ref))
    ) {
      return 'not_held'
    }
    if (!(input.now - Date.parse(owner.updatedAt) >= WSL_MOVED_ROW_PURGE_GRACE_MS)) {
      return 'grace'
    }
    if (input.unsettledDistroKeys.has(wslMoveJournalKey(distro))) {
      return 'unsettled'
    }
    // Until downgrade targets pass the floor (#74345), which keeps a mapped-drive or folder move's chats; remove then.
    if (wslMoveRewriteDrives(owner).length > 0) {
      return 'mapped_drive'
    }
    if (ref.kind === 'folder') {
      return 'folder'
    }
    // Tabs and texts of a workspace that stayed are kept under this row until its host has them.
    if (owner.unmovedWorktreePaths?.length) {
      return 'stayed_workspace'
    }
    const projectRef = ref.kind === 'repo' ? { repoId: ref.id } : { folderWorkspaceId: ref.id }
    const recorded =
      ref.kind === 'repo' ? isRecordedWslMovedRepo(ref.id) : isRecordedWslMovedFolder(ref.id)
    if (!recorded || wslMoveHostDistro(projectRef)?.toLowerCase() !== distro.toLowerCase()) {
      return 'unrecorded'
    }
    const movedGuid =
      input.acceptedDistroGuids.get(owner.migrationId) ?? owner.manifest.source.distroGuid
    if (!movedGuid) {
      return 'no_guid'
    }
    const host = input.hosts.find(
      (entry) =>
        entry.environmentId === owner.destinationEnvironmentId &&
        entry.distro.toLowerCase() === distro.toLowerCase()
    )
    return host && hostListsProject(host, owner, ref, movedGuid) ? 'eligible' : 'no_fresh_answer'
  }
  return [
    ...input.repos
      .filter((repo) => repo.orcadRetained && isLocalWslMoveRow(repo))
      .map((repo) => ({ kind: 'repo' as const, id: repo.id, row: repo })),
    ...input.folderWorkspaces
      .filter((folder) => folder.orcadRetained && isLocalWslMoveRow(folder))
      .map((folder) => ({ kind: 'folder' as const, id: folder.id, row: folder }))
  ].map(({ kind, id, row }) => {
    const ref: WslMoveRowRef = { kind, id }
    return { ref, verdict: verdictOf(ref, row) }
  })
}

/** The rows to purge now: every eligible one (see `wslMovedRowPurgeVerdicts`). */
export function planWslMovedRowPurge(input: WslMovedRowPurgeInput): WslMoveRowRef[] {
  return (wslMovedRowPurgeVerdicts(input) ?? []).flatMap(({ ref, verdict }) =>
    verdict === 'eligible' ? [ref] : []
  )
}

/** Drops only the local rows named, saving through `save` on change; returns how many went. */
export function removeWslMovedRows(
  state: Pick<PersistedState, 'repos' | 'folderWorkspaces' | 'projects' | 'projectHostSetups'>,
  refs: readonly WslMoveRowRef[],
  save: (domains: ['repos', 'folderWorkspaces', 'projects', 'projectHostSetups']) => void
): number {
  const keys = new Set(refs.map(wslMoveRowKey))
  const purged = (kind: WslMoveRowRef['kind'], row: Repo | FolderWorkspace): boolean =>
    isLocalWslMoveRow(row) && keys.has(wslMoveRowKey({ kind, id: row.id }))
  const repos = state.repos.filter((repo) => !purged('repo', repo))
  const folderWorkspaces = state.folderWorkspaces?.filter((folder) => !purged('folder', folder))
  const removed =
    state.repos.length -
    repos.length +
    (state.folderWorkspaces?.length ?? 0) -
    (folderWorkspaces?.length ?? 0)
  if (removed > 0) {
    state.repos = repos
    state.folderWorkspaces = folderWorkspaces
    // Repo-backed projects and setups derive from the rows, as after any removal.
    applyProjectHostSetupCompatibilityState(state, repos)
    save(['repos', 'folderWorkspaces', 'projects', 'projectHostSetups'])
  }
  return removed
}
