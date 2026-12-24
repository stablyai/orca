// The assigned workspace a worker was given, and the directory its terminal last reported.
import { access } from 'node:fs/promises'
import { getRepoExecutionHostId } from '../../shared/execution-host/execution-host'
import type { BotTreeWorker } from '../../shared/bots/bot-tree'
import { getRepoIdFromWorktreeId, splitWorktreeIdForFilesystem } from '../../shared/worktree/id'
import { parseWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'

export type BotTreeWorkspace = {
  path: string | null
  branch: string | null
  hostId: string | null
  linkedPR: number | null
  missing: boolean
}

/** Only for this host's paths: its disk cannot say a workspace elsewhere is gone. */
function goneFromDisk(path: string): Promise<boolean> {
  return access(path).then(
    () => false,
    () => true
  )
}

export async function readBotTreeWorkspaces(
  runtime: OrcaRuntimeService,
  ids: ReadonlySet<string>
): Promise<Map<string, BotTreeWorkspace>> {
  const found = new Map<string, BotTreeWorkspace>()
  if (ids.size === 0) {
    return found
  }
  const store = runtime.requireStore()
  const listed = await runtime
    .listManagedWorktrees(undefined, Number.MAX_SAFE_INTEGER)
    .then((result) => new Map(result.worktrees.map((worktree) => [worktree.id, worktree])))
    .catch(() => new Map<string, never>())
  const folders = runtime.listFolderWorkspaces()
  const repos = store.getRepos()
  for (const id of ids) {
    const scope = parseWorkspaceKey(id)
    if (scope?.type === 'folder') {
      const folder = folders.find((entry) => entry.id === scope.folderWorkspaceId)
      const hostId = folder ? getRepoExecutionHostId(folder) : null
      found.set(id, {
        path: folder?.folderPath ?? null,
        branch: null,
        hostId,
        linkedPR: null,
        missing: !folder || (hostId === 'local' && (await goneFromDisk(folder.folderPath)))
      })
      continue
    }
    const worktreeId = scope?.type === 'worktree' ? scope.worktreeId : id
    const worktree = listed.get(worktreeId)
    const repo = repos.find((entry) => entry.id === getRepoIdFromWorktreeId(worktreeId))
    const hostId = worktree?.hostId ?? (repo ? getRepoExecutionHostId(repo) : null)
    const local = hostId === null || hostId === 'local'
    const path = worktree?.path ?? splitWorktreeIdForFilesystem(worktreeId)?.worktreePath ?? null
    found.set(id, {
      path,
      branch: worktree?.branch ? worktree.branch.replace(/^refs\/heads\//, '') : null,
      hostId,
      linkedPR: worktree?.linkedPR ?? null,
      missing: local && path !== null && (await goneFromDisk(path))
    })
  }
  return found
}

export async function observedCwd(
  runtime: OrcaRuntimeService,
  handle: string | null | undefined
): Promise<BotTreeWorker['observedCwd']> {
  const path = handle ? await runtime.resolveTerminalCwd(handle).catch(() => null) : null
  return path ? { state: 'observed', path } : { state: 'unknown' }
}
