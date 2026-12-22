import { realpath } from 'node:fs/promises'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../shared/execution-host/execution-host'
import type { Repo } from '../../../shared/repository/repo-types'
import { composeWorktreeId, splitWorktreeId } from '../../../shared/worktree/id'
import {
  isWorktreeHostIdentity,
  getExecutionHostIdFromWorktreeHostIdentity
} from '../../../shared/worktree/host-qualified-identity'
import { normalizeWorkspaceSessionKeyToWorkspaceId } from '../../../shared/workspace/identity/workspace-scope'
import { persistedKeysByRepoId } from '../../persistence/restoring-sessions/invalid-workspace-layout-purge'
import type { GitWorktreeInfo } from '../../../shared/worktree/types'
import { areWorktreePathsEqual } from '../../git/worktrees/catalog/worktree-path-comparison'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'

type MainWorktreeStore = Pick<RuntimeStore, 'peekWorktreeMetaForHost' | 'getWorkspaceSession'>

function caseVariant(left: string, right: string): boolean {
  const a = left.normalize('NFC')
  const b = right.normalize('NFC')
  return a !== b && a.toLowerCase() === b.toLowerCase()
}

// A typed registration can differ from both Git's current spelling and the saved tab IDs.
function savedMainPath(store: MainWorktreeStore, repo: Repo, listed: string): string | undefined {
  const session = store.getWorkspaceSession?.(LOCAL_EXECUTION_HOST_ID)
  const keys = session && persistedKeysByRepoId(session).get(repo.id)
  if (!keys) {
    return
  }
  let match: string | undefined
  for (const key of keys) {
    if (
      isWorktreeHostIdentity(key) &&
      getExecutionHostIdFromWorktreeHostIdentity(key) !== LOCAL_EXECUTION_HOST_ID
    ) {
      continue
    }
    const id = normalizeWorkspaceSessionKeyToWorkspaceId(key)
    const path = splitWorktreeId(id)?.worktreePath
    if (!path || !caseVariant(path, listed)) {
      continue
    }
    const meta = store.peekWorktreeMetaForHost?.(id, LOCAL_EXECUTION_HOST_ID)
    if (meta?.instanceId && meta.hostId === LOCAL_EXECUTION_HOST_ID) {
      if (match && match !== path) {
        return
      }
      match = path
    }
  }
  return match
}

export async function preserveRegisteredMainWorktreePath(
  store: MainWorktreeStore | null | undefined,
  repo: Repo,
  rows: GitWorktreeInfo[]
): Promise<GitWorktreeInfo[]> {
  const main = rows[0]
  if (
    process.platform !== 'darwin' ||
    !main?.isMainWorktree ||
    main.isBare ||
    main.prunable ||
    repo.kind === 'folder' ||
    repo.folderUpgradeGitRootPath ||
    getRepoExecutionHostId(repo) !== LOCAL_EXECUTION_HOST_ID ||
    !store?.peekWorktreeMetaForHost
  ) {
    return rows
  }

  const alias = main.path !== repo.path
  if (
    alias &&
    (!caseVariant(repo.path, main.path) ||
      rows.some((row) => areWorktreePathsEqual(row.path, repo.path)) ||
      !areWorktreePathsEqual(await realpath(repo.path), main.path))
  ) {
    return rows
  }

  const listed = store.peekWorktreeMetaForHost(
    composeWorktreeId(repo.id, main.path),
    LOCAL_EXECUTION_HOST_ID
  )
  const registered = alias
    ? store.peekWorktreeMetaForHost(composeWorktreeId(repo.id, repo.path), LOCAL_EXECUTION_HOST_ID)
    : listed
  if (!listed && registered?.instanceId && registered.hostId === LOCAL_EXECUTION_HOST_ID) {
    return [{ ...main, path: repo.path }, ...rows.slice(1)]
  }

  let path = main.path
  const saved = !listed && !registered ? savedMainPath(store, repo, main.path) : undefined
  if (saved && !rows.some((row) => areWorktreePathsEqual(row.path, saved))) {
    const canonical = await realpath(saved).catch(() => null)
    if (canonical && areWorktreePathsEqual(canonical, main.path)) {
      path = saved
    }
  }
  if (path === repo.path) {
    return rows
  }
  return [{ ...main, path, registeredMainWorktreePath: repo.path }, ...rows.slice(1)]
}
