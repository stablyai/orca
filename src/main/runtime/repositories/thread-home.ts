import { errnoCodeOrUnknown } from '#shared/errors/errno-code'
import {
  THREAD_HOME_GROUP_PREFIX,
  isThreadWorkspaceId
} from '#shared/folder-workspaces/thread-home'
import type { RuntimeGroupFolderCreateInput } from '../workspaces/creation/runtime-group-folder-setup'
import { randomUUID } from 'node:crypto'
import { lstat, mkdir, rmdir } from 'node:fs/promises'
import { findEnclosingGitDir } from '../../git/source-control/resolve-git-dir'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { isRepoOnCatalogHost } from '#shared/execution-host/execution-host'
import {
  isPathInsideOrEqual,
  isWindowsAbsolutePathLike,
  normalizeRuntimePathForComparison
} from '#shared/file-access/cross-platform-path'
import { profileStateRoot } from '../../bots/core/profile-state-root'
import { FolderWorkspaceCreateRefusedError } from '../../project-groups/folder-workspace-create-refusal'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import { hasStartupJournalFiles } from '../agent-session/records/persisted-agent-session-database-file'
import { peekActiveAgentSessionRecordStore } from '../session-tabs/chat/migrated-folder-workspace-rekey'
import type { FolderWorkspaceCreateResult } from '#shared/folder-workspaces/folder-workspace-create'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '#shared/project/groups/project-group-types'

function threadFoldersPath() {
  return join(profileStateRoot(), 'threads')
}

async function prepareThreadRoot() {
  const threads = threadFoldersPath()
  await mkdir(threads, { recursive: true, mode: 0o700 })
  if (!(await lstat(threads)).isDirectory()) {
    throw new Error('Thread root must be a directory')
  }
  const repo = await findEnclosingGitDir(threads)
  if (repo) {
    throw new Error(
      `Cannot start a thread without a project inside Git repository ${repo.worktreeRoot}`
    )
  }
  return threads
}

export function isThreadHomeGroup(group: ProjectGroup) {
  return (
    (group.createdFrom === 'thread-home' ||
      (group.createdFrom === 'manual' && group.id.startsWith(THREAD_HOME_GROUP_PREFIX))) &&
    isRepoOnCatalogHost(group) &&
    (group.parentPath === null || isLegacyThreadHomeFolder(group.parentPath))
  )
}

const allocationFields = new Set([
  'projectGroupId',
  'agentLaunchMode',
  'name',
  'folderPath',
  'creatorProvenance',
  'rendererOwnsSetup',
  'signal',
  'terminalImageViewerSupported'
])

// This only allocates. Refuse create-and-launch requests before committing a workspace.
export function isThreadHomeAllocation(input: RuntimeGroupFolderCreateInput) {
  return (
    input.agentLaunchMode === 'structured' &&
    Object.entries(input).every(([key, value]) => value === undefined || allocationFields.has(key))
  )
}

function threadHomeGroup(store: RuntimeStore): ProjectGroup {
  // Keep legacy Home and its shared working directory intact for existing sessions.
  return (
    store
      .getProjectGroups()
      .find((group) => group.parentPath === null && isThreadHomeGroup(group)) ??
    store.createProjectGroup({ name: 'No project', createdFrom: 'thread-home' })
  )
}

/** Makes a workspace in its own folder, named by the workspace's ID. */
export async function createThreadWorkspace(
  store: RuntimeStore,
  create: (input: {
    workspaceId: string
    projectGroupId: string
    folderPath: string
  }) => Promise<FolderWorkspaceCreateResult>
): Promise<FolderWorkspaceCreateResult> {
  const id = randomUUID()
  const folderPath = join(await prepareThreadRoot(), id)
  await mkdir(folderPath, { mode: 0o700 })
  try {
    return await create({
      workspaceId: id,
      projectGroupId: threadHomeGroup(store).id,
      folderPath
    })
  } catch (error) {
    await removeUnreferencedDirectory(store, folderPath)
    throw error
  }
}

/** Makes a workspace in a folder the user already has, which Orca neither creates nor removes. */
export async function createWorkspaceWithoutProject(
  store: RuntimeStore,
  requestedPath: string,
  create: Parameters<typeof createThreadWorkspace>[1]
): Promise<FolderWorkspaceCreateResult> {
  const folderPath = requestedPath === '~' ? homedir() : requestedPath
  // A relative path, or on Windows one without a drive, would resolve against this process's own folder.
  const absolute =
    process.platform === 'win32' ? isWindowsAbsolutePathLike(folderPath) : isAbsolute(folderPath)
  if (!absolute) {
    throw new FolderWorkspaceCreateRefusedError(`folder_workspace_path_missing:${folderPath}`)
  }
  return create({
    workspaceId: randomUUID(),
    projectGroupId: threadHomeGroup(store).id,
    folderPath
  })
}

export function isThreadFolder(workspaceId: string, folderPath: string) {
  return isThreadWorkspaceId(workspaceId) && folderPath === join(threadFoldersPath(), workspaceId)
}

function isLegacyThreadHomeFolder(folderPath: string) {
  return (
    normalizeRuntimePathForComparison(folderPath) ===
    normalizeRuntimePathForComparison(join(threadFoldersPath(), 'home'))
  )
}

async function removeUnreferencedDirectory(store: RuntimeStore, folderPath: string) {
  try {
    if (
      !(await lstat(threadFoldersPath())).isDirectory() ||
      store.getFolderWorkspaces().some((row) => isPathInsideOrEqual(folderPath, row.folderPath)) ||
      store.getRepos().some((repo) => isPathInsideOrEqual(folderPath, repo.path)) ||
      store
        .getProjectGroups()
        .some((group) => group.parentPath && isPathInsideOrEqual(folderPath, group.parentPath))
    ) {
      return
    }
    await rmdir(folderPath)
  } catch (error) {
    const code = errnoCodeOrUnknown(error)
    if (code !== 'ENOENT' && code !== 'ENOTEMPTY' && code !== 'EEXIST') {
      console.warn('[threads] Could not remove empty directory', folderPath, error)
    }
  }
}

/** A chat moved to another workspace still starts in its old folder. */
async function savedChatMayStartIn(folderPath: string): Promise<boolean> {
  const chats = peekActiveAgentSessionRecordStore()
  return chats
    ? chats
        .listRecords()
        .some(
          ({ launchDirectory }) =>
            launchDirectory !== undefined && isPathInsideOrEqual(folderPath, launchDirectory)
        )
    : hasStartupJournalFiles(getProfileUserDataPath())
}

export async function removeEmptyThreadFolder(store: RuntimeStore, workspace: FolderWorkspace) {
  if (
    isRepoOnCatalogHost(workspace) &&
    isThreadFolder(workspace.id, workspace.folderPath) &&
    store
      .getProjectGroups()
      .some((group) => group.id === workspace.projectGroupId && isThreadHomeGroup(group)) &&
    !(await savedChatMayStartIn(workspace.folderPath))
  ) {
    await removeUnreferencedDirectory(store, workspace.folderPath)
  }
}
