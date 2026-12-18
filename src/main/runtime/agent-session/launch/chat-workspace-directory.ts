import { access, constants, lstat, realpath, stat } from 'node:fs/promises'
import { isAbsolute, join, resolve, win32 } from 'node:path'
import type { AgentLaunchTarget } from '../../../../shared/agent-launch/contracts/agent-launch-intent'
import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import { isWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { findLinkedWorktreeGitDirectory } from '../../../../shared/git/worktrees/git-worktree-admin'
import { isValidGitDirectory, resolveGitDir } from '../../../git/source-control/resolve-git-dir'
import { WORKSPACE_ON_OTHER_RUNTIME } from '../../../../shared/remote-runtime/protocol/preflight-runtime-capabilities'
import {
  isRepoOnCatalogHost,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../shared/execution-host/execution-host'
import { splitWorktreeIdForFilesystem } from '../../../../shared/worktree/id'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import {
  folderCatalogOf,
  resolveKeyedFolderWorkspace,
  WorkspaceSelectorAmbiguousError
} from '../../workspaces/catalog/workspace-selector-candidates'
import { readRuntimeWorktreeMetadata } from '../../workspaces/catalog/runtime-listing-metadata'
import { isRuntimeFolderWorkspaceIdForRepo } from '../../workspaces/catalog/runtime-folder-workspace'
import { isCanonicalPathContained } from '../../workspaces/task-folder/task-folder-symlink'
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

/** A discovered worktree can lack Orca metadata. Verify both sides of its Git registration. */
async function registeredGitRoot(repo: string, checkout: string, signal: AbortSignal) {
  const [owner, root] = await Promise.all([realpath(repo), realpath(checkout)])
  if (owner === root) {
    return (await isValidGitDirectory(await resolveGitDir(root))) ? root : undefined
  }
  const admin = await findLinkedWorktreeGitDirectory(owner, root, { signal })
  return admin && (await realpath(await resolveGitDir(root))) === admin ? root : undefined
}

async function savedChatWorkspaceRoot(
  store: RuntimeStore,
  id: string
): Promise<string | undefined> {
  const folder = resolveKeyedFolderWorkspace(folderCatalogOf(store), id)
  if (folder) {
    return isRepoOnCatalogHost(folder) ? folder.folderPath : undefined
  }
  const parsed = splitWorktreeIdForFilesystem(id)
  if (!parsed || !isAbsolute(parsed.worktreePath) || isWslUncPath(parsed.worktreePath)) {
    return undefined
  }
  const [repo, duplicate] = store.getRepos().filter((row) => row.id === parsed.repoId)
  if (
    !repo ||
    duplicate ||
    !isRepoOnCatalogHost(repo) ||
    !isAbsolute(repo.path) ||
    isWslUncPath(repo.path)
  ) {
    return undefined
  }
  if (isFolderRepo(repo) && !isRuntimeFolderWorkspaceIdForRepo(repo, id)) {
    return undefined
  }
  const meta = readRuntimeWorktreeMetadata(store, repo, id)
  if (!meta && !isFolderRepo(repo)) {
    const signal = AbortSignal.timeout(1_000)
    return waitForPromiseWithSignal(
      registeredGitRoot(repo.path, parsed.worktreePath, signal),
      signal
    ).catch(() => undefined)
  }
  if (!meta || (meta.hostId && meta.hostId !== LOCAL_EXECUTION_HOST_ID)) {
    return undefined
  }
  return meta.taskFolderRoot ?? (isFolderRepo(repo) ? repo.path : parsed.worktreePath)
}

export function chatWorkspacePathResolver(
  store: () => RuntimeStore,
  lookup: (id: string) => Promise<{
    worktree: { path: string; taskFolderRoot?: string | null }
    executionHostId: string
  }>
) {
  return async (id: string, fallback?: 'saved'): Promise<string> => {
    // A stalled catalog scan must not hold the Codex account lock indefinitely.
    const signal = fallback === 'saved' ? AbortSignal.timeout(2_000) : undefined
    try {
      const { worktree, executionHostId } = await waitForPromiseWithSignal(lookup(id), signal)
      if (fallback === 'saved' && executionHostId !== LOCAL_EXECUTION_HOST_ID) {
        throw new Error('worktree_execution_host_unresolved')
      }
      return worktree.taskFolderRoot ?? worktree.path
    } catch (error) {
      if (
        fallback !== 'saved' ||
        !(error instanceof Error) ||
        error instanceof WorkspaceSelectorAmbiguousError ||
        error.message === WORKSPACE_ON_OTHER_RUNTIME ||
        error.message === 'selector_ambiguous' ||
        error.message === 'worktree_execution_host_unresolved' ||
        error.message.startsWith('folder_workspace_')
      ) {
        throw error
      }
      const saved = await savedChatWorkspaceRoot(store(), id)
      if (saved && isAbsolute(saved) && !isWslUncPath(saved)) {
        return saved
      }
      throw error
    }
  }
}

export type ChatLaunchDirectory = { cwd: string; workspaceRoot: string }

async function matchesLegacyDirectory(directory: string, folder: string): Promise<boolean> {
  let saved = resolve(directory)
  if (saved === folder) {
    return true
  }
  if (process.platform !== 'win32' || isWslUncPath(saved) || win32.relative(saved, folder) !== '') {
    return false
  }
  // A junction on a case-sensitive Windows volume can redirect to a case-only sibling.
  while (saved !== folder && win32.dirname(saved) !== saved) {
    if ((await lstat(saved)).isSymbolicLink()) {
      return false
    }
    saved = win32.dirname(saved)
    folder = win32.dirname(folder)
  }
  return true
}

async function containsChatFolder(base: string, folder: string) {
  if (!isCanonicalPathContained(folder, base)) {
    return false
  }
  if (process.platform !== 'win32' || folder.startsWith(base)) {
    return true
  }
  if (isWslUncPath(base)) {
    return false
  }
  // win32.relative folds case even under a case-sensitive parent.
  const relative = win32.relative(base, folder)
  let ancestor = folder
  for (let i = relative ? relative.split(win32.sep).length : 0; i > 0; i--) {
    ancestor = win32.dirname(ancestor)
  }
  const [root, candidate] = await Promise.all([
    stat(base, { bigint: true }),
    stat(ancestor, { bigint: true })
  ])
  return root.ino !== 0n && root.dev === candidate.dev && root.ino === candidate.ino
}

export async function canonicalWorkspaceDirectory(
  root: string,
  directory: string,
  mode: 'select' | 'pinned' | 'legacy'
): Promise<ChatLaunchDirectory | null> {
  const [base, folder] = await Promise.all([realpath(root), realpath(directory)])
  if (!(await containsChatFolder(base, folder))) {
    return null
  }
  if (
    (mode === 'pinned' && directory !== folder) ||
    (mode === 'legacy' &&
      isCanonicalPathContained(directory, base) &&
      !(await matchesLegacyDirectory(directory, folder)))
  ) {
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
    hostLaunchDirectory,
    'pinned'
  )
  if (!folder) {
    throw new AgentLaunchSurfaceUnavailableError(
      'The chat folder moved or is no longer inside the workspace.'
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
  const folder = await canonicalWorkspaceDirectory(root, join(root, cwd), 'select').catch(
    () => null
  )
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
