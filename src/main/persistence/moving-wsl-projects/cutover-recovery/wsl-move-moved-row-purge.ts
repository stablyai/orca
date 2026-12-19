/**
 * Slice 9e: a finished move's retained local rows leave once the move has stayed `retained` for the
 * grace period and its host has itself listed the project. Only the row goes. Its chats, sessions,
 * worktree metadata and lineage stay keyed by the same id, where the moved-chat record finds them,
 * and the journal keeps the move. A same-id row of any other host is never touched.
 */
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import type { HostRepoCatalogSnapshot } from '../../../../shared/execution-host/host-repo-catalog-snapshot'
import type { PersistedState } from '../../../../shared/orca-profiles/persisted-state-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { WslMoveCutover } from '../../../../shared/wsl-move/wsl-move-cutover'
import { wslMoveJournalKey } from '../../../../shared/wsl-move/wsl-move-cutover'
import { isLocalWslMoveRow, wslMoveHostDistro } from '../quiescence/wsl-move-scope-guard'
import {
  canProveRepoIdsNotWslMoved,
  isRecordedWslMovedFolder,
  isRecordedWslMovedRepo
} from '../desktop-state/wsl-moved-chat-record-lookup'
import { wslMoveRowKey, wslMoveScopeRefs, type WslMoveRowRef } from './wsl-move-retained-source'
import { applyProjectHostSetupCompatibilityState } from '../../tracking-repos/project-host-compatibility'
import { getRepoRoutingConnectionId } from '../../../../shared/execution-host/execution-host'

/** Owner decision (a): per move, counted in the `retained` phase. */
export const WSL_MOVED_ROW_PURGE_GRACE_MS = 14 * 24 * 60 * 60 * 1000

export type WslMovedRowPurgeHost = {
  environmentId: string
  distro: string
  snapshot: HostRepoCatalogSnapshot
}

export type WslMovedRowPurgeInput = {
  cutovers: readonly Readonly<WslMoveCutover>[]
  repos: readonly Repo[]
  folderWorkspaces: readonly FolderWorkspace[]
  /** Saved WSL hosts with the catalog each last answered itself; never asked here (E9). */
  hosts: readonly WslMovedRowPurgeHost[]
  /** Journal keys of distros a replaced-distro re-take still waits on: their hosts may be stale. */
  waitingDistroKeys: ReadonlySet<string>
  now: number
}

// Linux paths are case-sensitive, so only repeated and trailing slashes are folded.
function samePosixPath(left: string, right: string): boolean {
  const fold = (path: string) => path.replace(/\/+/g, '/').replace(/(.)\/$/, '$1')
  return fold(left) === fold(right)
}

/** The host itself listed the project at the folder the move took it to. */
function hostListsProject(
  host: WslMovedRowPurgeHost,
  owner: Readonly<WslMoveCutover>,
  ref: WslMoveRowRef
): boolean {
  const { payload } = owner.manifest
  if (ref.kind === 'repo') {
    const taken = payload.repositories.find((entry) => entry.id === ref.id)
    return (
      !!taken &&
      host.snapshot.repos.some(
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
    (host.snapshot.folderWorkspaces ?? []).some(
      (folder) => folder.id === ref.id && samePosixPath(folder.folderPath, taken.folderPath)
    )
  )
}

/**
 * The rows to purge now. Each must be a local row its newest retained move still holds, unchanged
 * since (its mark has no `sourceChangedAt`), past the grace, in the readable record and fence, and
 * listed by that move's own host. `released` alone never counts: an older build may strip it, so
 * the host's own listing is what proves the project is there.
 */
export function planWslMovedRowPurge(input: WslMovedRowPurgeInput): WslMoveRowRef[] {
  if (!canProveRepoIdsNotWslMoved()) {
    return []
  }
  const byId = new Map(input.cutovers.map((cutover) => [cutover.migrationId, cutover]))
  const refs: WslMoveRowRef[] = []
  const visit = (ref: WslMoveRowRef, row: Repo | FolderWorkspace): void => {
    const mark = row.orcadRetained
    const owner = mark && !mark.sourceChangedAt ? byId.get(mark.migrationId) : undefined
    const { distro } = owner?.manifest.source ?? {}
    const retainedSince = owner ? Date.parse(owner.updatedAt) : Number.NaN
    if (
      !owner ||
      !distro ||
      owner.phase !== 'retained' ||
      !(input.now - retainedSince >= WSL_MOVED_ROW_PURGE_GRACE_MS) ||
      input.waitingDistroKeys.has(wslMoveJournalKey(distro)) ||
      !wslMoveScopeRefs(owner).some((scoped) => wslMoveRowKey(scoped) === wslMoveRowKey(ref))
    ) {
      return
    }
    const projectRef = ref.kind === 'repo' ? { repoId: ref.id } : { folderWorkspaceId: ref.id }
    const recorded =
      ref.kind === 'repo' ? isRecordedWslMovedRepo(ref.id) : isRecordedWslMovedFolder(ref.id)
    const host = input.hosts.find(
      (entry) =>
        entry.environmentId === owner.destinationEnvironmentId &&
        entry.distro.toLowerCase() === distro.toLowerCase()
    )
    if (
      recorded &&
      wslMoveHostDistro(projectRef)?.toLowerCase() === distro.toLowerCase() &&
      host &&
      hostListsProject(host, owner, ref)
    ) {
      refs.push(ref)
    }
  }
  for (const repo of input.repos) {
    if (isLocalWslMoveRow(repo)) {
      visit({ kind: 'repo', id: repo.id }, repo)
    }
  }
  for (const folder of input.folderWorkspaces) {
    if (isLocalWslMoveRow(folder)) {
      visit({ kind: 'folder', id: folder.id }, folder)
    }
  }
  return refs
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
