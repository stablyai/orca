import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../shared/execution-host/execution-host'
import { throwIfSignalAborted } from '../../shared/concurrency/abort-signal-reason'
import { parsePtySessionId } from '../../shared/terminal/pty/lifecycle/pty-session-id-format'
import { parsePaneKey } from '../../shared/workspace-layout/stable-pane-id'
import { isFolderRepo } from '../../shared/repository/repo-kind'
import type { Repo } from '../../shared/repository/repo-types'
import { splitWorktreeId, worktreeIdentityKey } from '../../shared/worktree/id'
import {
  homeOfPersonWorkspace,
  isPersonWorkspaceKey
} from '../../shared/workspace/identity/person-workspace-key'
import { isFolderWorkspaceIdForRepo } from '../ipc/worktrees/folder-workspace-model'
import type { Store } from '../persistence/loading-store/store'
import { readAllWorktreeMetaForHost } from '../persistence/host-qualified-worktree-meta'
import type { ProjectRuntimeResolutionStore } from '../workspaces/execution-host/local-project-runtime-resolution'
import type { collectPtyHydrationInventory } from './pty-hydration-inventory'
import { listRegisteredPtys, registerPty } from './pty-registry'
import { getVerifiedLocalFolderWorkspaceKeys } from './verified-local-folder-workspaces'

export type HydrationStore = Pick<
  Store,
  | 'getRepos'
  | 'getProjectGroups'
  | 'getFolderWorkspaces'
  | 'getAllWorktreeMeta'
  | 'getAllWorktreeMetaForHost'
> &
  ProjectRuntimeResolutionStore

type LocalRepoCatalog = {
  byId: Map<string, Repo>
  ownerCountById: Map<string, number>
}

type Row = Awaited<ReturnType<typeof collectPtyHydrationInventory>>['sessions'][number]

export function publishPtyInventoryRows(
  store: HydrationStore,
  signal: AbortSignal,
  rows: Row[],
  liveGitWorktreeIdsByKey: Map<string, string | null>,
  onHydratedPty?: (id: string, worktree: string) => void,
  proofRepo?: Repo
): boolean {
  let complete = true
  const currentRepos = store.getRepos()
  const currentRepoCatalog = getLocalRepoCatalog(currentRepos)
  if (proofRepo) {
    const currentRepo = currentRepoCatalog.byId.get(proofRepo.id)
    if (!currentRepo || isFolderRepo(currentRepo) || currentRepo.path !== proofRepo.path) {
      return false
    }
  }
  const verifiedFolderWorktreeIds = proofRepo
    ? new Set<string>()
    : getVerifiedFolderWorktreeIds(store, currentRepoCatalog)
  const verifiedLocalFolderKeys = proofRepo
    ? new Set<string>()
    : getVerifiedLocalFolderWorkspaceKeys({
        folderWorkspaces: store.getFolderWorkspaces(),
        projectGroups: store.getProjectGroups(),
        repos: currentRepos
      })
  const alreadyRegistered = new Set(listRegisteredPtys().map((pty) => pty.ptyId))
  for (const { info, isCurrent } of rows) {
    throwIfSignalAborted(signal)
    if (alreadyRegistered.has(info.sessionId)) {
      continue
    }
    if (!isCurrent()) {
      complete = false
      continue
    }
    const { worktreeId } = parsePtySessionId(info.sessionId)
    if (!worktreeId || !isVerifiedLocalWorktree(worktreeId)) {
      continue
    }
    onHydratedPty?.(info.sessionId, worktreeId)
    registerPty({
      ptyId: info.sessionId,
      worktreeId,
      sessionId: info.sessionId,
      // Unmounted, so no pane owns it yet: pane-matching consumers keep seeing null.
      paneKey: null,
      // Lets the Resource Manager name the row by its tab and classify it before the pane mounts.
      ...(info.paneKey && parsePaneKey(info.paneKey) ? { restoredPaneKey: info.paneKey } : {}),
      pid:
        typeof info.pid === 'number' && Number.isFinite(info.pid) && info.pid > 0 ? info.pid : null
    })
    alreadyRegistered.add(info.sessionId)
  }
  return complete

  function isVerifiedLocalWorktree(worktreeId: string): boolean {
    if (isPersonWorkspaceKey(worktreeId)) {
      const home = homeOfPersonWorkspace(worktreeId)
      return home !== null && verifiedLocalFolderKeys.has(home)
    }
    if (verifiedLocalFolderKeys.has(worktreeId) || verifiedFolderWorktreeIds.has(worktreeId)) {
      return true
    }
    const repoId = splitWorktreeId(worktreeId)?.repoId
    const repo = repoId ? currentRepoCatalog.byId.get(repoId) : undefined
    return (
      repo !== undefined &&
      !isFolderRepo(repo) &&
      (!proofRepo || repo.id === proofRepo.id) &&
      typeof liveGitWorktreeIdsByKey.get(worktreeIdentityKey(worktreeId)) === 'string'
    )
  }
}

export function getLocalRepoCatalog(repos: Repo[]): LocalRepoCatalog {
  const byId = new Map<string, Repo>()
  const ownerCountById = new Map<string, number>()
  const ambiguousIds = new Set<string>()
  for (const repo of repos) {
    ownerCountById.set(repo.id, (ownerCountById.get(repo.id) ?? 0) + 1)
    if (getRepoExecutionHostId(repo) !== LOCAL_EXECUTION_HOST_ID) {
      continue
    }
    if (byId.has(repo.id)) {
      ambiguousIds.add(repo.id)
    } else {
      byId.set(repo.id, repo)
    }
  }
  for (const repoId of ambiguousIds) {
    byId.delete(repoId)
  }
  return { byId, ownerCountById }
}

function getVerifiedFolderWorktreeIds(
  store: HydrationStore,
  repoCatalog: LocalRepoCatalog
): Set<string> {
  const verified = new Set<string>()
  const metadata = readAllWorktreeMetaForHost(store, LOCAL_EXECUTION_HOST_ID)
  for (const [worktreeId, meta] of Object.entries(metadata)) {
    const parsed = splitWorktreeId(worktreeId)
    const repo = parsed ? repoCatalog.byId.get(parsed.repoId) : undefined
    const hasLocalAuthority =
      meta.hostId === LOCAL_EXECUTION_HOST_ID ||
      (meta.hostId === undefined && repoCatalog.ownerCountById.get(parsed?.repoId ?? '') === 1)
    if (
      repo &&
      isFolderRepo(repo) &&
      hasLocalAuthority &&
      isFolderWorkspaceIdForRepo(repo, worktreeId)
    ) {
      verified.add(worktreeId)
    }
  }
  return verified
}
