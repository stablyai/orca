import { access, constants, realpath, stat } from 'node:fs/promises'
import { isAbsolute, join, relative, sep, win32 } from 'node:path'
import type { AgentLaunchTarget } from '../../../../shared/agent-launch/contracts/agent-launch-intent'
import { isWslUncPath } from '../../../../shared/file-access/wsl-paths'
import {
  isRepoOnCatalogHost,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../shared/execution-host/execution-host'
import { splitWorktreeIdForFilesystem } from '../../../../shared/worktree/id'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import {
  folderCatalogOf,
  resolveKeyedFolderWorkspace,
  WORKSPACE_SELECTOR_NOT_FOUND
} from '../../workspaces/catalog/workspace-selector-candidates'
import { readRuntimeWorktreeMetadata } from '../../workspaces/catalog/runtime-listing-metadata'
import { isRuntimeFolderWorkspaceIdForRepo } from '../../workspaces/catalog/runtime-folder-workspace'
import { isFloatingWorkspaceId } from '../../../../shared/workspace/identity/floating-workspace-worktree'
import { AgentLaunchSurfaceUnavailableError } from '../../../agent-launch/agent-launch-surface-refusal'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import {
  isLocalBotHomeDirectory,
  lookupFolderWorkspace
} from '../../../workspaces/cleanup/chat-history/deleted-bot-home-paths'

export function localBotLaunchDirectory(store: RuntimeStore, folderId: string): string | undefined {
  const folder = lookupFolderWorkspace(store, folderId)
  const home = folder && !folder.connectionId ? folder.folderPath : undefined
  return isLocalBotHomeDirectory(home) ? home : undefined
}

/** A cold scan can miss a checkout. Only use a host-owned, saved root to recheck a pin. */
function savedChatWorkspaceRoot(store: RuntimeStore, id: string): string | undefined {
  const folder = resolveKeyedFolderWorkspace(folderCatalogOf(store), id, LOCAL_EXECUTION_HOST_ID)
  if (folder) {
    return folder.folderPath
  }
  const parsed = splitWorktreeIdForFilesystem(id)
  if (!parsed || !isAbsolute(parsed.worktreePath)) {
    return undefined
  }
  const repo = store.getRepos().find((row) => row.id === parsed.repoId && isRepoOnCatalogHost(row))
  if (!repo || (isFolderRepo(repo) && !isRuntimeFolderWorkspaceIdForRepo(repo, id))) {
    return undefined
  }
  const meta = readRuntimeWorktreeMetadata(store, repo, id)
  if (!meta || (meta.hostId && meta.hostId !== LOCAL_EXECUTION_HOST_ID)) {
    return undefined
  }
  return meta.taskFolderRoot ?? (isFolderRepo(repo) ? repo.path : parsed.worktreePath)
}

export function chatWorkspacePathResolver(
  store: () => RuntimeStore,
  lookup: (id: string) => Promise<{ worktree: { path: string; taskFolderRoot?: string | null } }>
) {
  return async (id: string, fallback?: 'saved'): Promise<string> => {
    try {
      const { worktree } = await lookup(id)
      return worktree.taskFolderRoot ?? worktree.path
    } catch (error) {
      if (
        fallback === 'saved' &&
        error instanceof Error &&
        error.message === WORKSPACE_SELECTOR_NOT_FOUND
      ) {
        const saved = savedChatWorkspaceRoot(store(), id)
        if (saved) {
          return saved
        }
      }
      throw error
    }
  }
}

export type ChatLaunchDirectory = { cwd: string; workspaceRoot: string }

export async function canonicalWorkspaceDirectory(
  root: string,
  directory: string
): Promise<ChatLaunchDirectory | null> {
  const [base, folder] = await Promise.all([realpath(root), realpath(directory)])
  const rel = relative(base, folder)
  if (isAbsolute(rel) || rel === '..' || rel.startsWith(`..${sep}`)) {
    return null
  }
  return (await stat(folder)).isDirectory() ? { cwd: folder, workspaceRoot: base } : null
}

/** Check the agent installation in the same directory the chat will use. */
export async function chatSupportDirectory(
  worktree: { path: string; taskFolderRoot?: string | null },
  hostLaunchDirectory?: string
): Promise<string> {
  if (!hostLaunchDirectory) {
    return worktree.path
  }
  const folder = await canonicalWorkspaceDirectory(
    worktree.taskFolderRoot ?? worktree.path,
    hostLaunchDirectory
  )
  if (!folder) {
    throw new AgentLaunchSurfaceUnavailableError(
      'The chat folder is no longer inside the workspace.'
    )
  }
  return folder.cwd
}

export async function resolveChatWorkspaceDirectory(
  target: Extract<AgentLaunchTarget, { kind: 'existing' }>,
  cwd: string,
  isBotHome = false
): Promise<string> {
  const root = target.workspacePath
  if (
    !root ||
    !isAbsolute(root) ||
    target.connectionId ||
    isWslUncPath(root) ||
    isFloatingWorkspaceId(target.worktree)
  ) {
    throw new AgentLaunchSurfaceUnavailableError(
      '--cwd requires a workspace on the chat execution host.'
    )
  }
  if (
    !cwd.trim() ||
    win32.parse(cwd).root ||
    cwd.split(/[\\/]/).includes('..') ||
    cwd.includes('\0')
  ) {
    throw new AgentLaunchSurfaceUnavailableError(
      '--cwd must be a workspace-relative path without ".." segments.'
    )
  }
  const folder = await canonicalWorkspaceDirectory(root, join(root, cwd)).catch(() => null)
  if (!folder) {
    throw new AgentLaunchSurfaceUnavailableError(
      '--cwd must name an accessible directory inside the workspace.'
    )
  }
  // A bot reads its identity and memory from the root of its registered home.
  if (isBotHome && folder.cwd !== folder.workspaceRoot) {
    throw new AgentLaunchSurfaceUnavailableError('A bot chat must start in its home folder.')
  }
  if (process.platform !== 'win32') {
    await access(folder.cwd, constants.X_OK).catch(() => {
      throw new AgentLaunchSurfaceUnavailableError('Cannot enter the requested chat folder.')
    })
  }
  return folder.cwd
}
