import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import {
  getActiveSidebarWorkspaceId,
  parseWorkspaceKey
} from '../../../../shared/workspace/identity/workspace-scope'
import { splitWorktreeIdForFilesystem } from '../../../../shared/worktree/id'
import { worktreeMetaIdentityKey } from '../../../../shared/worktree/identity'
import { windowOwns } from '../../session-tabs/person/person-workspace-target'

type WorktreeMetaLabel = { displayName?: string; instanceId?: string; hostId?: ExecutionHostId }
export type ActiveWorkspaceContext = {
  worktreeId: string
  /** Host-qualified identity key; absent for folders and rows known only from storage. */
  identityKey?: string
  /** Execution host owning the workspace when known; disambiguates twin raw IDs across hosts. */
  hostId?: ExecutionHostId
  /** True when terminals cannot be attributed via this runtime's local catalog lookup. */
  terminalsUnavailable?: boolean
  path: string
  branch: string
  displayName: string
}

/** The scoped key is set for folder workspaces and remote focus; the legacy id alone misses those. */
export function activeSessionWorkspaceId(
  session:
    | { activeWorkspaceKey?: string | null; activeWorktreeId?: string | null }
    | null
    | undefined
): string | null {
  return getActiveSidebarWorkspaceId(
    session?.activeWorkspaceKey ?? null,
    session?.activeWorktreeId ?? null
  )
}

/** A call naming no workspace searches the focused one, then every workspace (null). */
export function terminalSearchScopes(
  targetWorktreeId: string | null,
  session: Parameters<typeof activeSessionWorkspaceId>[0]
): (string | null)[] {
  const focused = targetWorktreeId ? null : activeSessionWorkspaceId(session)
  return focused ? [focused, null] : [targetWorktreeId]
}

/** "Every workspace" (null) leaves out teammates' own lists in a shared agent's Home. */
export function inSearchScope(worktreeId: string, scope: string | null): boolean {
  return scope ? worktreeId === scope : windowOwns(worktreeId)
}

/**
 * Catalog lookups for the focused id, in order. A remote stamp stays scoped so a paired-server
 * focus never borrows a local twin's row. A local (or unstamped) focus keeps its pre-host-field
 * answer: a stale local stamp, e.g. after the repo moved hosts, must not turn into null.
 */
export function activeWorkspaceSelectorScopes(
  hostId: ExecutionHostId | undefined
): ({ requiredHostId: ExecutionHostId } | undefined)[] {
  if (hostId === undefined) {
    return [undefined]
  }
  return hostId === LOCAL_EXECUTION_HOST_ID
    ? [{ requiredHostId: hostId }, undefined]
    : [{ requiredHostId: hostId }]
}

/** What `MobileRelayHostCatalog.workspaceContext` answers: a paired server's listed workspace. */
export type PairedWorkspaceContextSource = {
  workspaceContext(
    hostId: ExecutionHostId,
    worktreeId: string
  ): Promise<ActiveWorkspaceContext | null>
}

/**
 * The focused workspace the local catalog could not resolve. A paired server's workspace lives in
 * that server's store, so it comes from the server rows the desktop holds; anything else, and a
 * server the desktop cannot answer for, falls back to the desktop's stored rows.
 */
export async function resolveRemoteWorkspaceContext(
  store: StoredWorkspaceContextStore | null | undefined,
  paired: PairedWorkspaceContextSource | null,
  worktreeId: string,
  hostId?: ExecutionHostId
): Promise<ActiveWorkspaceContext | null> {
  if (paired && hostId && parseExecutionHostId(hostId)?.kind === 'runtime') {
    const context = await paired.workspaceContext(hostId, worktreeId).catch(() => null)
    if (context) {
      return { ...context, hostId: context.hostId ?? hostId, terminalsUnavailable: true }
    }
  }
  const stored = resolveStoredWorkspaceContext(store, worktreeId, hostId)
  return stored ? { ...stored, terminalsUnavailable: true } : null
}

/** The stored facts needed to describe a workspace the local catalog cannot resolve. */
export type StoredWorkspaceContextStore = {
  getFolderWorkspaces?: () => readonly {
    id: string
    name: string
    folderPath: string
    executionHostId?: ExecutionHostId | null
  }[]
  getWorktreeMeta?: (worktreeId: string) => WorktreeMetaLabel | null | undefined
  getWorktreeMetaForHost?: (
    worktreeId: string,
    hostId: ExecutionHostId
  ) => WorktreeMetaLabel | undefined
  getRepos?: () => readonly {
    id: string
    displayName: string
    connectionId?: string | null
    executionHostId?: ExecutionHostId | null
  }[]
}

/**
 * Describe an active remote workspace from persisted rows. A remote worktree is absent from the
 * local catalog, but its id, path and display name are still what a workspace-scoped plugin needs.
 * The id stays raw: terminal listing and agent-status rows key on the raw id, and the host filter
 * below already picks the right copy of a twin id. Local rows never fall back, so a stale focus
 * on a removed local worktree stays null instead of naming a workspace that no longer exists.
 */
export function resolveStoredWorkspaceContext(
  store: StoredWorkspaceContextStore | null | undefined,
  worktreeId: string,
  hostId?: ExecutionHostId
): ActiveWorkspaceContext | null {
  if (hostId === LOCAL_EXECUTION_HOST_ID) {
    return null
  }
  const scope = parseWorkspaceKey(worktreeId)
  if (scope?.type === 'folder') {
    const folder = store
      ?.getFolderWorkspaces?.()
      .find(
        (candidate) =>
          candidate.id === scope.folderWorkspaceId &&
          (!hostId || (candidate.executionHostId ?? LOCAL_EXECUTION_HOST_ID) === hostId)
      )
    const folderHostId = folder?.executionHostId ?? LOCAL_EXECUTION_HOST_ID
    return folder && folderHostId !== LOCAL_EXECUTION_HOST_ID
      ? {
          worktreeId,
          hostId: folderHostId,
          path: folder.folderPath,
          branch: '',
          displayName: nonEmpty(folder.name, folder.folderPath)
        }
      : null
  }
  const id = scope?.type === 'worktree' ? scope.worktreeId : worktreeId
  const parsed = splitWorktreeIdForFilesystem(id)
  if (!parsed?.repoId || !parsed.worktreePath) {
    return null
  }
  const repo = store
    ?.getRepos?.()
    .find(
      (candidate) =>
        candidate.id === parsed.repoId && (!hostId || getRepoExecutionHostId(candidate) === hostId)
    )
  const meta = hostId ? store?.getWorktreeMetaForHost?.(id, hostId) : store?.getWorktreeMeta?.(id)
  // Without a known remote host the row may be a removed local worktree; never guess.
  const rowHostId = hostId ?? (repo ? getRepoExecutionHostId(repo) : undefined)
  if ((!meta && !repo) || !rowHostId || rowHostId === LOCAL_EXECUTION_HOST_ID) {
    return null
  }
  // Host-qualified: a same-id row of another host never lends this workspace its identity.
  const identityKey = worktreeMetaIdentityKey(id, store?.getWorktreeMetaForHost?.(id, rowHostId))
  return {
    worktreeId: id,
    ...(identityKey ? { identityKey } : {}),
    hostId: rowHostId,
    path: parsed.worktreePath,
    branch: '',
    displayName: nonEmpty(meta?.displayName, repo?.displayName, parsed.worktreePath)
  }
}

/** First nonempty, trimmed label; an empty final value stays empty. */
function nonEmpty(...values: readonly (string | undefined)[]): string {
  return values.find((value) => value && value.trim().length > 0)?.trim() ?? ''
}

export type WorkspaceContextTarget = { hostId?: ExecutionHostId; worktreeId: string }

/** Resolves a session or explicit window workspace target through the local catalog, then remote fallback. */
export async function resolveWorkspaceContextTarget(input: {
  target?: WorkspaceContextTarget
  session:
    | {
        activeWorkspaceKey?: string | null
        activeWorktreeId?: string | null
        activeWorkspaceExecutionHostId?: ExecutionHostId | null
      }
    | null
    | undefined
  resolveCatalog: (
    selector: string,
    scope: { requiredHostId: ExecutionHostId } | undefined
  ) => Promise<{
    id: string
    identity?: { key: string }
    hostId?: ExecutionHostId
    displayName: string
    git: { path: string; branch: string }
  }>
  store: StoredWorkspaceContextStore | null | undefined
  paired: PairedWorkspaceContextSource | null
}): Promise<ActiveWorkspaceContext | null> {
  const hostId = input.target
    ? input.target.hostId
    : (input.session?.activeWorkspaceExecutionHostId ?? undefined)
  const worktreeId = input.target
    ? input.target.worktreeId
    : activeSessionWorkspaceId(input.session)
  if (!worktreeId) {
    return null
  }
  // Explicit window targets stay host-scoped so a missing local row never falls back to a same-ID remote row.
  const scopes =
    input.target && hostId ? [{ requiredHostId: hostId }] : activeWorkspaceSelectorScopes(hostId)
  for (const scope of scopes) {
    try {
      const resolved = await input.resolveCatalog(`id:${worktreeId}`, scope)
      const resolvedHostId = resolved.hostId ?? hostId
      return {
        worktreeId: resolved.id,
        ...(resolved.identity ? { identityKey: resolved.identity.key } : {}),
        ...(resolvedHostId ? { hostId: resolvedHostId } : {}),
        path: resolved.git.path,
        branch: resolved.git.branch,
        displayName: resolved.displayName
      }
    } catch {
      // A remote worktree is not in the local catalog; project what the stored row knows.
    }
  }
  return resolveRemoteWorkspaceContext(input.store, input.paired, worktreeId, hostId)
}
