import { cleanupGate, cleanupTarget } from '../../../workspaces/removal/cleanup-gate'
import { dirname } from 'node:path'
import type { AgentSessionExecutionLocation } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { StructuredSessionRemovedWorkspaceKind } from '../../../../shared/agent-session/view/open-structured-agent-session'
import {
  getRepoExecutionHostId,
  getRepoSshConnectionId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../shared/execution-host/execution-host'
import { resolveQualifiedFolderWorkspaceResult } from '../../../../shared/folder-workspaces/folder-workspace-execution-host'
import { isFloatingWorkspaceId } from '../../../../shared/workspace/identity/floating-workspace-worktree'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import type { Repo } from '../../../../shared/repository/repo-types'
import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import { parseWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { splitWorktreeIdForFilesystem } from '../../../../shared/worktree/id'
import { beginWatcherInstall } from '../../../workspaces/removal/watcher-removal-gate'
import { areWorktreePathsEqual } from '../../../git/worktrees/catalog/worktree-path-comparison'
import { preserveFolderUpgradeWorktreePathAsync } from '../../../workspaces/catalog/folder-upgrade-worktree-path'
import { worktreeRetentionPathComparisonKey } from '../../../workspaces/catalog/worktree-retention-path-comparison'
import { resolveFloatingWorkspacePath } from '../../../persistence/restoring-sessions/floating-workspace-normalization'
import { getAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import { resolveLocalProjectRuntimeForRepo } from '../../../workspaces/execution-host/local-project-runtime-resolution'
import { localWorktreePathPresence } from '../../../workspaces/catalog/local-worktree-path-presence'
import {
  readAllWorktreeMetaForHost,
  readWorktreeMetaForHost
} from '../../../persistence/host-qualified-worktree-meta'
import {
  isRuntimeFolderWorkspaceIdForRepo,
  getRuntimeFolderWorkspaceRootId
} from '../../workspaces/catalog/runtime-folder-workspace'
import { scanRuntimeWorktreesUntilNotOvertaken } from '../../workspaces/catalog/runtime-witnessed-worktree-scan'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { wslMovedChatFolder } from '../../../persistence/moving-wsl-projects/desktop-state/wsl-moved-chat-drive-refresh'
import type { RuntimeWorktreeScanResult } from '../../workspaces/catalog/repo-worktree-resolution-scan'

export class StructuredWorkspaceUnavailable extends Error {
  constructor(
    readonly reason: 'removed' | 'unknown' | 'obsolete',
    readonly workspaceKind?: StructuredSessionRemovedWorkspaceKind
  ) {
    super('Chat workspace is unavailable')
  }
}

function workspacePathsMatch(
  leftPath: string,
  rightPath: string,
  executionHostId: AgentSessionExecutionLocation['executionHostId'],
  wslDistro: string | null
): boolean {
  if (areWorktreePathsEqual(leftPath, rightPath)) {
    return true
  }
  // Local macOS APFS/HFS+ treats NFD and NFC spellings as one directory; keep remote/Linux byte-exact.
  return (
    executionHostId === LOCAL_EXECUTION_HOST_ID &&
    !wslDistro &&
    process.platform === 'darwin' &&
    worktreeRetentionPathComparisonKey(leftPath, 'darwin') ===
      worktreeRetentionPathComparisonKey(rightPath, 'darwin')
  )
}

/** A moved project's workspace, from the moved-chat record where its row can't say. */
function movedChatWorkspace(
  store: RuntimeStore,
  { executionHostId, workspaceId }: AgentSessionExecutionLocation
): { path: string; registered: () => boolean } | null {
  const path =
    executionHostId === LOCAL_EXECUTION_HOST_ID ? wslMovedChatFolder(store, workspaceId) : null
  return path === null
    ? null
    : { path, registered: () => wslMovedChatFolder(store, workspaceId) !== null }
}

// A retained record addresses a resource; only that resource's owner can admit publication.
export async function prepareStructuredWorkspaceAuthority(
  store: RuntimeStore,
  location: AgentSessionExecutionLocation,
  scanRepo: (repo: Repo) => Promise<RuntimeWorktreeScanResult>
) {
  const { workspaceId, executionHostId } = location
  const folder = parseWorkspaceKey(workspaceId)
  let path: string
  let connectionId: string | undefined
  let registered: () => boolean
  let repo: Repo | undefined
  let affirmative = false
  const moved = movedChatWorkspace(store, location)
  if (moved) {
    // Its chats stay here; the host, not a scan here, owns its files.
    ;({ path, registered } = moved)
  } else if (folder?.type === 'folder') {
    const folderNow = () =>
      resolveQualifiedFolderWorkspaceResult(
        {
          folderWorkspaces: store.getFolderWorkspaces(),
          projectGroups: store.getProjectGroups(),
          repos: store.getRepos()
        },
        folder.folderWorkspaceId,
        executionHostId
      )
    const selected = folderNow()
    if (selected.kind !== 'selected') {
      throw selected.kind === 'missing'
        ? new StructuredWorkspaceUnavailable('removed', 'folder')
        : new StructuredWorkspaceUnavailable('unknown')
    }
    const row = selected.value.workspace
    path = row.folderPath
    connectionId = selected.value.connectionId ?? undefined
    registered = () => {
      const now = folderNow()
      return (
        now.kind === 'selected' &&
        now.value.workspace.id === row.id &&
        now.value.workspace.createdAt === row.createdAt &&
        now.value.workspace.projectGroupId === row.projectGroupId &&
        workspacePathsMatch(
          now.value.workspace.folderPath,
          path,
          executionHostId,
          location.wslDistro
        ) &&
        now.value.connectionId === selected.value.connectionId
      )
    }
  } else if (isFloatingWorkspaceId(workspaceId)) {
    if (executionHostId !== LOCAL_EXECUTION_HOST_ID) {
      throw new StructuredWorkspaceUnavailable('unknown')
    }
    // The local floating namespace survives cwd loss through the existing launch fallback.
    const configured = store.getSettings().floatingTerminalCwd
    path = resolveFloatingWorkspacePath(configured || '~', getAppEnvironment().getPath('home'))
    registered = () => store.getSettings().floatingTerminalCwd === configured
  } else {
    const parsed = splitWorktreeIdForFilesystem(workspaceId)
    if (!parsed) {
      throw new StructuredWorkspaceUnavailable('unknown')
    }
    const rows = store.getRepos().filter((row) => row.id === parsed.repoId)
    // Disconnected hosts keep their persisted rows, so no row anywhere means the project was removed.
    if (rows.length === 0) {
      throw new StructuredWorkspaceUnavailable('removed', 'project')
    }
    const owners = rows.filter((row) => getRepoExecutionHostId(row) === executionHostId)
    if (owners.length !== 1) {
      throw new StructuredWorkspaceUnavailable('unknown')
    }
    repo = owners[0]
    const owner = repo
    path = isFolderRepo(owner) ? owner.path : parsed.worktreePath
    connectionId = getRepoSshConnectionId(owner) ?? undefined
    const runtimeNow = () => {
      const value = resolveLocalProjectRuntimeForRepo(store, owner)
      return value?.status === 'resolved' ? value.runtime.cacheKey : value?.repair.cacheKey
    }
    const runtimeKey = runtimeNow()
    const metaId =
      Object.keys(readAllWorktreeMetaForHost(store, executionHostId)).find((id) => {
        const candidate = splitWorktreeIdForFilesystem(id)
        return (
          candidate?.repoId === parsed.repoId &&
          (isFolderRepo(owner)
            ? id === workspaceId
            : workspacePathsMatch(
                candidate.worktreePath,
                path,
                executionHostId,
                location.wslDistro
              ))
        )
      }) ?? workspaceId
    const metaNow = () => readWorktreeMetaForHost(store, metaId, executionHostId)
    const occupant = metaNow()
    affirmative = !!occupant
    if (
      isFolderRepo(owner) &&
      (!isRuntimeFolderWorkspaceIdForRepo(owner, workspaceId) ||
        (workspaceId !== getRuntimeFolderWorkspaceRootId(owner) && !occupant))
    ) {
      throw new StructuredWorkspaceUnavailable('removed', 'folder')
    }
    registered = () => {
      const current = store
        .getRepos()
        .filter((row) => row.id === owner.id && getRepoExecutionHostId(row) === executionHostId)
      const meta = metaNow()
      return (
        current.length === 1 &&
        workspacePathsMatch(current[0].path, owner.path, executionHostId, location.wslDistro) &&
        isFolderRepo(current[0]) === isFolderRepo(owner) &&
        (getRepoSshConnectionId(current[0]) ?? undefined) === connectionId &&
        runtimeNow() === runtimeKey &&
        meta?.instanceId === occupant?.instanceId &&
        !!meta === !!occupant
      )
    }
  }
  const leave = cleanupGate.admit(cleanupTarget(workspaceId, executionHostId, '', path))
  let install: ReturnType<typeof beginWatcherInstall>
  try {
    install = beginWatcherInstall(path, connectionId)
  } catch (error) {
    leave()
    throw error
  }
  const release = Object.assign(
    () => {
      try {
        install()
      } finally {
        leave()
      }
    },
    { isCurrent: install.isCurrent }
  )
  try {
    if (repo && !isFolderRepo(repo)) {
      const scan = await scanRuntimeWorktreesUntilNotOvertaken(store, repo, (owner) =>
        withTimeout(scanRepo(owner), 5_000, { ok: false, worktrees: [] })
      )
      if (scan.superseded) {
        throw new StructuredWorkspaceUnavailable('obsolete')
      }
      const worktrees = scan.ok
        ? await preserveFolderUpgradeWorktreePathAsync(repo, scan.worktrees)
        : []
      const listed =
        scan.ok &&
        worktrees.some((row) =>
          workspacePathsMatch(row.path, path, executionHostId, location.wslDistro)
        )
      if (!listed) {
        if (
          scan.ok &&
          executionHostId === LOCAL_EXECUTION_HOST_ID &&
          !location.wslDistro &&
          worktrees.some(
            (row) =>
              row.isMainWorktree &&
              workspacePathsMatch(row.path, repo!.path, executionHostId, location.wslDistro)
          )
        ) {
          const [exists, repoPresent, parentPresent] = await Promise.all([
            localWorktreePathPresence(path),
            localWorktreePathPresence(repo.path),
            localWorktreePathPresence(dirname(path))
          ])
          if (
            exists === 'missing' &&
            repoPresent === 'directory' &&
            parentPresent === 'directory'
          ) {
            throw new StructuredWorkspaceUnavailable('removed', 'git-worktree')
          }
        }
        if (!affirmative) {
          throw new StructuredWorkspaceUnavailable('unknown')
        }
      }
    }
    const current = () => install.isCurrent() && registered()
    const check = () => {
      if (!current()) {
        throw new StructuredWorkspaceUnavailable('obsolete')
      }
    }
    check()
    return { current, check, release }
  } catch (error) {
    release()
    throw error
  }
}
