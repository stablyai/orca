import {
  type ExecutionHostId,
  getConnectionExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '#shared/execution-host/execution-host'
import { parseWslUncPath, toWindowsWslUncPath } from '#shared/file-access/wsl-paths'
import { parseAppSshPtyId } from '#shared/remote-runtime/ssh/ssh-pty-id'
import { getPtyExecutionHost } from '#shared/terminal/pty/lifecycle/terminal-execution-host'
import { TEAMMATE_HOMES_SESSION_PARTITION } from '#shared/workspace-session/teammate-homes-session-partition'
import { FLOATING_TERMINAL_WORKTREE_ID } from '#shared/workspace/identity/floating-workspace-id'
import { worktreeIdsEqual } from '#shared/worktree/id'
import type { PtyProcessInfo } from '../../../../providers/pty/process-info'
import {
  createIncrementalResolvedWorktreeLookup,
  findResolvedWorktreeIdForPath,
  inferWorktreeIdFromPtyId,
  type ResolvedWorktree
} from '../../../workspaces/catalog/runtime-worktree-path-identity'
import {
  indexPersistedPtySurfaceBindings,
  indexPersistedPtyWorktreeBindings,
  type PersistedPtyBindingIndexes
} from '../../identity/runtime-worktree-binding-index'
import { isTeammatePty } from '../../records/pty-audience'
import { indexFloatingSnapshotPtyBindings } from '../floating-snapshot-pty-bindings'
import type { PtyHostDeps } from '../pty-host-contract'
import type { PtyInventoryRequest } from './pty-census'

export type LiveSessionPlace = {
  worktreeId: string | null
  worktreeInferredFromCwd: boolean
  /** The saved pane this very process ran in, when it is known to be the same one. */
  restoredSurface: { tabId: string; paneKey: string } | null
}

// Rank both WSL spellings by the same length so a wsl.localhost parent cannot beat its wsl$ child.
function cwdCandidate(row: ResolvedWorktree, path = row.path): ResolvedWorktree {
  const wsl = parseWslUncPath(path)
  const candidate = wsl ? toWindowsWslUncPath(wsl.linuxPath, wsl.distro) : path
  return candidate === row.path ? row : { ...row, path: candidate }
}

/** Decides which workspace each listed session belongs to, from what the host, the saved session and the records say. */
export class LiveSessionWorkspaces {
  private readonly findResolvedWorktree: ReturnType<typeof createIncrementalResolvedWorktreeLookup>
  private readonly floatingPtyBindings: ReturnType<typeof indexFloatingSnapshotPtyBindings>
  private readonly persistedBindingsByHostId = new Map<string, PersistedPtyBindingIndexes>()
  private cwdCandidatesByHost?: Map<ExecutionHostId, ResolvedWorktree[]>

  constructor(
    private readonly deps: Pick<PtyHostDeps, 'host' | 'records' | 'tabs'>,
    private readonly request: PtyInventoryRequest
  ) {
    this.findResolvedWorktree = createIncrementalResolvedWorktreeLookup(request.resolvedWorktrees)
    this.floatingPtyBindings = indexFloatingSnapshotPtyBindings(
      deps.tabs().mobileSessionTabsByWorktree.get(FLOATING_TERMINAL_WORKTREE_ID),
      (tab) => deps.tabs().getMobileTerminalPaneKey(tab)
    )
  }

  placeOf(session: PtyProcessInfo): LiveSessionPlace {
    const persisted = this.persistedBindingsFor(session.id)
    const boundWorktreeId = this.boundWorktreeId(
      session,
      persisted.worktreeIdByPtyId.get(session.id)
    )
    const worktreeInferredFromCwd = boundWorktreeId === undefined
    const worktreeId = boundWorktreeId ?? this.worktreeForCwd(session)
    const surface = persisted.surfaceByPtyId.get(session.id)
    const isRestored =
      surface &&
      session.incarnationId &&
      surface.incarnationId === session.incarnationId &&
      worktreeId &&
      worktreeIdsEqual(surface.worktreeId, worktreeId)
    return { worktreeId, worktreeInferredFromCwd, restoredSurface: isRestored ? surface : null }
  }

  private worktreeForCwd(session: PtyProcessInfo): string | null {
    const hostId =
      getPtyExecutionHost(session.id) ?? getConnectionExecutionHostId(this.request.connectionId)
    if (!session.cwd || hostId === 'foreign') {
      return null
    }
    if (!this.cwdCandidatesByHost) {
      const rows = this.request.resolvedWorktrees
      const candidates = rows.map((row) => cwdCandidate(row))
      // Append Task Folder roots so an actual checkout at the same path still wins an unscoped tie.
      for (const row of rows) {
        const root = row.taskFolderRoot
        if (root && root !== row.path) {
          candidates.push(cwdCandidate(row, root))
        }
      }
      this.cwdCandidatesByHost = Map.groupBy(
        candidates,
        (row) => row.hostId ?? LOCAL_EXECUTION_HOST_ID
      )
    }
    return findResolvedWorktreeIdForPath(
      this.cwdCandidatesByHost.get(hostId) ?? [],
      session.cwd,
      this.request.targetWorktreeId
    )
  }

  /** The workspace something names for the session; undefined when only its directory can tell. */
  private boundWorktreeId(
    session: PtyProcessInfo,
    persistedWorktreeId: string | undefined
  ): string | undefined {
    const providerWorktree = this.findNamed(session.worktreeId)
    if (providerWorktree) {
      return providerWorktree.id
    }
    const persistedWorktree = this.findNamed(persistedWorktreeId)
    const inferredWorktreeId = inferWorktreeIdFromPtyId(session.id)
    // Explicit unresolved provider ownership wins unless the session id proves it predates a persisted rename.
    if (
      session.worktreeId &&
      persistedWorktree &&
      inferredWorktreeId &&
      worktreeIdsEqual(session.worktreeId, inferredWorktreeId)
    ) {
      return persistedWorktree.id
    }
    const recordedPty = this.deps.records.ptysById.get(session.id)
    // Floating workspaces do not resolve as worktrees; retain their sentinel instead of re-filing by cwd (#23428).
    const isFloating =
      this.floatingPtyBindings.has(session.id) ||
      recordedPty?.worktreeId === FLOATING_TERMINAL_WORKTREE_ID
    return (
      session.worktreeId ??
      persistedWorktree?.id ??
      // A binding outside a targeted list belongs to that sibling; cwd must not re-file it (#36716).
      persistedWorktreeId ??
      (isFloating ? FLOATING_TERMINAL_WORKTREE_ID : undefined) ??
      inferredWorktreeId ??
      (recordedPty && !recordedPty.worktreeInferredFromCwd ? recordedPty.worktreeId : undefined)
    )
  }

  private findNamed(worktreeId: string | undefined): ResolvedWorktree | undefined {
    return worktreeId ? this.findResolvedWorktree(worktreeId) : undefined
  }

  private persistedBindingsFor(ptyId: string): PersistedPtyBindingIndexes {
    const { connectionId } = this.request
    const sessionConnectionId = parseAppSshPtyId(ptyId)?.connectionId ?? connectionId ?? null
    // A teammate's terminal is saved in their own lists' partition, not the host's.
    const hostId = isTeammatePty(ptyId)
      ? TEAMMATE_HOMES_SESSION_PARTITION
      : getConnectionExecutionHostId(sessionConnectionId)
    const known = this.persistedBindingsByHostId.get(hostId)
    if (known) {
      return known
    }
    const session = this.deps.host.store?.getWorkspaceSession(hostId)
    const bindings = {
      worktreeIdByPtyId: indexPersistedPtyWorktreeBindings(session),
      surfaceByPtyId: indexPersistedPtySurfaceBindings(session)
    }
    this.persistedBindingsByHostId.set(hostId, bindings)
    return bindings
  }
}
