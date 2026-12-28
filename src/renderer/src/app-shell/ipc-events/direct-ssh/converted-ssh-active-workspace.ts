// Follows the open workspace of a converted SSH host to the host's Orca server.

import type { SshManagedServerLinkedProject } from '../../../../../shared/remote-runtime/ssh/ssh-types'
import { normalizeRuntimePathForComparison } from '../../../../../shared/file-access/cross-platform-path'
import { splitWorktreeId } from '../../../../../shared/worktree/id'
import { parseWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import type { Repo } from '../../../../../shared/repository/repo-types'
import {
  type ExecutionHostId,
  getRepoExecutionHostId,
  toRuntimeExecutionHostId,
  toSshExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { AppState } from '@/store/types'
import { useAppStore } from '@/store/index'
import {
  selectDetectedWorktreesByRepo,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'

export type HostServer = {
  environmentId: string
  /** This computer still lists the host's projects, also those no move took. */
  holdsUnmoved: boolean
  linked: readonly SshManagedServerLinkedProject[]
}

export async function fetchServerWorktrees(environmentId: string): Promise<void> {
  const executionHostId = toRuntimeExecutionHostId(environmentId)
  const state = useAppStore.getState()
  const repos = state.repos.filter((repo) => getRepoExecutionHostId(repo) === executionHostId)
  await Promise.all(repos.map((repo) => state.fetchWorktrees(repo.id, { executionHostId })))
}

// Watch later scans: startup may precede server rows or fail, so missing rows cannot prove absence.
export function rehomeActiveWorkspaceWhenKnown(
  targetId: string,
  server: HostServer,
  serverRepoIds: ReadonlyMap<string, string>,
  isCurrent: () => boolean
): void {
  if (rehomeActiveWorkspace(targetId, server, serverRepoIds) !== 'pending') {
    return
  }
  const unsubscribe = useAppStore.subscribe((state, previous) => {
    if (!isCurrent()) {
      unsubscribe()
      return
    }
    const startupScanFinished =
      state.startupWorktreeRefreshCompleted && !previous.startupWorktreeRefreshCompleted
    if (
      !startupScanFinished &&
      selectWorktreesByRepo(state) === selectWorktreesByRepo(previous) &&
      selectDetectedWorktreesByRepo(state) === selectDetectedWorktreesByRepo(previous) &&
      state.activeWorktreeId === previous.activeWorktreeId &&
      state.activeWorkspaceExecutionHostId === previous.activeWorkspaceExecutionHostId
    ) {
      return
    }
    if (rehomeActiveWorkspace(targetId, server, serverRepoIds) !== 'pending') {
      unsubscribe()
    } else if (startupScanFinished) {
      // Why: that scan may have started before the server's projects loaded, or failed for them.
      fetchServerWorktrees(server.environmentId).catch((error: unknown) => {
        console.warn('[ssh] Could not list the managed server worktrees:', error)
      })
    }
  })
}

export function linkedServerRepoIds(
  repos: readonly Repo[],
  targetId: string,
  environmentId: string,
  linked: readonly SshManagedServerLinkedProject[]
): Map<string, string> {
  const linkedPaths = new Set(linked.map((entry) => normalizeRuntimePathForComparison(entry.path)))
  const sshHostId = toSshExecutionHostId(targetId)
  const runtimeHostId = toRuntimeExecutionHostId(environmentId)
  const serverIdByPath = new Map(
    repos
      .filter((repo) => getRepoExecutionHostId(repo) === runtimeHostId)
      .map((repo) => [normalizeRuntimePathForComparison(repo.path), repo.id])
  )
  const mapping = new Map<string, string>()
  for (const repo of repos) {
    const path = normalizeRuntimePathForComparison(repo.path)
    const serverId = serverIdByPath.get(path)
    if (getRepoExecutionHostId(repo) === sshHostId && linkedPaths.has(path) && serverId) {
      mapping.set(repo.id, serverId)
    }
  }
  return mapping
}

type ServerCopy = { kind: 'found'; worktreeId: string } | { kind: 'absent' } | { kind: 'pending' }

/** Match server workspace by ID or checkout path; only a project absent from the loaded server catalog proves absence. */
function serverCopyOfWorkspace(
  worktreeId: string,
  runtimeHostId: ExecutionHostId,
  serverRepoIds: ReadonlyMap<string, string>
): ServerCopy {
  const state = useAppStore.getState()
  if (state.getKnownWorktreeById(worktreeId, runtimeHostId)) {
    return { kind: 'found', worktreeId }
  }
  const source =
    parseWorkspaceKey(worktreeId)?.type === 'folder' ? null : splitWorktreeId(worktreeId)
  if (!source) {
    return { kind: 'absent' }
  }
  const serverRepoId = state.repos.some(
    (repo) => repo.id === source.repoId && getRepoExecutionHostId(repo) === runtimeHostId
  )
    ? source.repoId
    : serverRepoIds.get(source.repoId)
  if (!serverRepoId) {
    return { kind: 'absent' }
  }
  const path = normalizeRuntimePathForComparison(source.worktreePath)
  // Why detected too: a checkout the server's visibility settings hide still exists there.
  const row = [
    ...(selectWorktreesByRepo(state)[serverRepoId] ?? []),
    ...(selectDetectedWorktreesByRepo(state)[serverRepoId]?.worktrees ?? [])
  ].find(
    (worktree) =>
      worktree.hostId === runtimeHostId && normalizeRuntimePathForComparison(worktree.path) === path
  )
  return row ? { kind: 'found', worktreeId: row.id } : { kind: 'pending' }
}

/** The host's list no longer has its project: nothing would stand behind the open workspace. */
function isWithoutProject(
  { repos }: AppState,
  worktreeId: string,
  sshHostId: ExecutionHostId
): boolean {
  const repoId =
    parseWorkspaceKey(worktreeId)?.type === 'folder' ? null : splitWorktreeId(worktreeId)?.repoId
  return (
    Boolean(repoId) &&
    !repos.some((repo) => repo.id === repoId && getRepoExecutionHostId(repo) === sshHostId)
  )
}

// Move active ownership off SSH or mounted panes keep dialing the stopped relay.
function rehomeActiveWorkspace(
  targetId: string,
  { environmentId, holdsUnmoved }: HostServer,
  serverRepoIds: ReadonlyMap<string, string>
): 'settled' | 'pending' {
  const state = useAppStore.getState()
  const sshHostId = toSshExecutionHostId(targetId)
  const runtimeHostId = toRuntimeExecutionHostId(environmentId)
  if (!state.activeWorktreeId || state.activeWorkspaceExecutionHostId !== sshHostId) {
    return 'settled'
  }
  const copy = serverCopyOfWorkspace(state.activeWorktreeId, runtimeHostId, serverRepoIds)
  if (copy.kind === 'pending') {
    return 'pending'
  }
  if (copy.kind === 'found') {
    state.setActiveWorktree(copy.worktreeId, runtimeHostId)
    return 'settled'
  }
  if (holdsUnmoved && !isWithoutProject(state, state.activeWorktreeId, sshHostId)) {
    return 'settled'
  }
  state.setActiveWorktree(null, undefined, {
    stateTransition: (current) => ({
      patch: current.repos.some((repo) => repo.id === current.activeRepoId)
        ? {}
        : { activeRepoId: null },
      activate: true
    })
  })
  return 'settled'
}
