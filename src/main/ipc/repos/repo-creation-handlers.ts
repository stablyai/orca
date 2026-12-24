import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { threadFolderRegistration } from './thread-folder-registration'
import type { BrowserWindow } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { randomUUID } from 'node:crypto'
import { access, mkdir, readdir, rm } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import type { Store } from '../../persistence/loading-store/store'
import type { Repo } from '../../../shared/repository/repo-types'
import type { RepositoryMetadataOwner } from '../../workspaces/catalog/imported-folder-project-link'
import { DEFAULT_REPO_BADGE_COLOR } from '../../../shared/repository/appearance/repo-badge-color'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../shared/execution-host/execution-host'
import { ensureDirectory } from '../../filesystem/ensure-directory'
import { probeGitAvailability } from '../../git/command-runner/host-routing/git-availability'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { inspectGitRepoForRegistrationAsync } from '../../git/repositories/discovery/repo-detection'
import {
  getClonePathComparisonKey,
  getSavedProjectPathKeys
} from '../../git/repositories/cloning/repo-clone-path'
import { detectRepoLocalMetadata } from '../../repository-icons/repo-icon-autodetect'
import { prepareLocalWorktreeRootForRepo } from '../../workspaces/creation/worktree-root-preparation'
import { invalidateAuthorizedRootsCache } from '../worktrees/removal/registered-worktree-roots-cache'
import {
  repoCreateFailure,
  type RepoCreateFailure
} from '../../../shared/repository/creation/repo-create-failure-copy'
import { emitRepoAdded } from './repo-added-telemetry'
import { notifyReposChanged } from './repos-changed-notification'
import { addLocalRepoFromPath } from './local-repo-registration'
import { restoreOrphanedChats } from '../../runtime/repositories/orphaned-chat-restore'
import { getDefaultCreateProjectParent } from '../../runtime/repositories/default-create-project-parent'
import { withoutWin32Namespace } from '../../runtime/repositories/win32-namespaced-project-path'

const GIT_AVAILABILITY_TIMEOUT_MS = 1500

// Only ENOENT proves Git absent; rejecting other failures preserves the renderer's unknown state.
export async function probeLocalGitAvailability(): Promise<boolean> {
  return probeGitAvailability(gitExecFileAsync, {
    cwd: process.cwd(),
    timeout: GIT_AVAILABILITY_TIMEOUT_MS
  })
}

export function registerRepoCreationHandlers(
  mainWindow: BrowserWindow | null,
  store: Store,
  enqueueMetadata: RepositoryMetadataOwner['enqueueRepositoryMetadata'],
  ipc: IpcHandleRegistrar,
  runtime?: OrcaRuntimeService
): void {
  // 两个入口共享注册、通知与索引更新。切换目录时不重开旧项目或还原历史。
  async function registerPickedRepo(
    path: string,
    kind?: 'folder' | 'git',
    displayName?: string,
    beforeRegister?: () => Promise<() => void>
  ) {
    const result = await addLocalRepoFromPath(
      store,
      path,
      kind,
      displayName,
      beforeRegister ? { preserveExistingKind: true, beforeRegister } : undefined
    )
    if ('error' in result || (beforeRegister && result.alreadyExisted)) {
      return result
    }
    if (!beforeRegister) {
      if (result.alreadyExisted) {
        await prepareLocalWorktreeRootForRepo(store, result.repo)
      } else {
        void restoreOrphanedChats(store, result.repo)
      }
    }
    invalidateAuthorizedRootsCache()
    notifyReposChanged(mainWindow)
    enqueueMetadata([result.repo])
    emitRepoAdded('folder_picker', result.alreadyExisted, result.repo.kind === 'git')
    return result
  }
  const choose = threadFolderRegistration(store, runtime, registerPickedRepo)
  ipc.handle('repos:threadFolder', (event, args: Parameters<typeof choose>[1]) =>
    choose(event.sender.id, args)
  )
  ipc.handle('repos:isGitAvailable', () => probeLocalGitAvailability())
  ipc.handle('repos:getDefaultCreateProjectParent', () =>
    getDefaultCreateProjectParent(store.getSettings())
  )

  ipc.handle(
    'repos:add',
    async (
      _event,
      args: { path: string; kind?: 'git' | 'folder'; displayName?: string }
    ): Promise<{ repo: Repo } | { error: string }> => {
      const result = await registerPickedRepo(args.path, args.kind, args.displayName)
      return 'error' in result ? result : { repo: result.repo }
    }
  )

  // An initial commit gives Git projects the HEAD ref needed for worktrees.
  ipc.handle(
    'repos:create',
    async (
      _event,
      args: { parentPath: string; name: string; kind: 'git' | 'folder' }
    ): Promise<{ repo: Repo } | RepoCreateFailure> => {
      const name = args.name?.trim() ?? ''
      const parentPath = withoutWin32Namespace(args.parentPath?.trim() ?? '')
      // Untrusted IPC kinds must not skip Git initialization yet persist as Git projects.
      const repoKind: 'git' | 'folder' = args.kind === 'folder' ? 'folder' : 'git'

      if (!name) {
        return repoCreateFailure('nameEmpty')
      }
      // Reject traversal even for direct IPC callers.
      if (/[\\/]/.test(name) || name === '.' || name === '..') {
        return repoCreateFailure('nameInvalid')
      }
      if (!parentPath) {
        return repoCreateFailure('parentRequired')
      }
      // Absolute parents keep target paths stable across process cwd changes.
      if (!isAbsolute(parentPath)) {
        return repoCreateFailure('parentNotAbsolute')
      }

      const targetPath = join(parentPath, name)
      let targetPathKeys = await getSavedProjectPathKeys(targetPath)
      // This creates a folder on this machine, so a remote project at the same path is not it.
      const isTargetRepo = (r: Repo): boolean =>
        targetPathKeys.includes(getClonePathComparisonKey(r.path)) &&
        getRepoExecutionHostId(r) === LOCAL_EXECUTION_HOST_ID

      // Repeated Create requests must share one registration.
      const existing = store.getRepos().find(isTargetRepo)
      if (existing) {
        emitRepoAdded('folder_picker', true, repoKind === 'git')
        return { repo: existing }
      }

      // Accept empty preexisting folders without overwriting user files.
      let createdDir = false
      let targetExists = false
      try {
        // Fresh installs may lack the default project parent.
        await ensureDirectory(parentPath)
        await access(targetPath)
        targetExists = true
      } catch (err) {
        // Only ENOENT proves the target is free; uncoded errors retain message-based compatibility.
        const code =
          err && typeof err === 'object' && 'code' in err
            ? (err as NodeJS.ErrnoException).code
            : undefined
        const looksLikeEnoent =
          code === 'ENOENT' ||
          (code === undefined && err instanceof Error && /ENOENT/.test(err.message))
        if (!looksLikeEnoent) {
          const message = err instanceof Error ? err.message : String(err)
          return repoCreateFailure('targetInaccessible', { detail: message })
        }
      }

      if (targetExists) {
        try {
          const entries = await readdir(targetPath)
          if (entries.length > 0) {
            return repoCreateFailure('targetNotEmpty', { name })
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err)
          return repoCreateFailure('readDirectoryFailed', { detail: message })
        }
      } else {
        try {
          await mkdir(targetPath, { recursive: false })
          createdDir = true
        } catch (err) {
          // A concurrent create may win mkdir; reuse its registration on EEXIST.
          const code =
            err && typeof err === 'object' && 'code' in err
              ? (err as NodeJS.ErrnoException).code
              : undefined
          const isEexist = code === 'EEXIST' || (err instanceof Error && /EEXIST/.test(err.message))
          if (isEexist) {
            const raceWinner = store.getRepos().find(isTargetRepo)
            if (raceWinner) {
              return { repo: raceWinner }
            }
          }
          const message = err instanceof Error ? err.message : String(err)
          return repoCreateFailure('createDirectoryFailed', {
            detail: message
          })
        }
      }

      if (repoKind === 'git') {
        // The failing Git step controls attribution and commit-only identity hints.
        let step: 'init' | 'commit' = 'init'
        try {
          // Host Git on purpose: the new repo has no project yet, even inside one.
          await gitExecFileAsync(['init'], { cwd: targetPath, hostGit: true })
          step = 'commit'
          await gitExecFileAsync(['commit', '--allow-empty', '-m', 'Initial commit'], {
            cwd: targetPath,
            // Host Git on purpose: the new repo has no project yet, even inside one.
            hostGit: true
          })
        } catch (err) {
          // Rollback may remove only what this request created; preserve preexisting folders.
          if (createdDir) {
            await rm(targetPath, { recursive: true, force: true }).catch(() => {})
          } else if (step === 'commit') {
            await rm(join(targetPath, '.git'), {
              recursive: true,
              force: true
            }).catch(() => {})
          }
          const message = err instanceof Error ? err.message : String(err)
          if (
            step === 'commit' &&
            /Please tell me who you are|user\.name|user\.email/i.test(message)
          ) {
            return repoCreateFailure('gitIdentityMissing')
          }
          return repoCreateFailure(step === 'init' ? 'gitInitFailed' : 'initialCommitFailed', {
            detail: message
          })
        }
      }

      // IPC calls interleave while awaiting filesystem and Git work; recheck before registration.
      targetPathKeys = await getSavedProjectPathKeys(targetPath)
      const raceWinner = store.getRepos().find(isTargetRepo)
      if (raceWinner) {
        // A concurrent winner owns the directory even if this request created it.
        emitRepoAdded('folder_picker', true, repoKind === 'git')
        return { repo: raceWinner }
      }

      // Register Git's checkout path so the new project stays its own selected checkout.
      const repoPath =
        repoKind === 'git'
          ? (await inspectGitRepoForRegistrationAsync(targetPath)).rootPath
          : targetPath
      const detected = await detectRepoLocalMetadata({
        repoPath,
        kind: repoKind,
        executionHostId: LOCAL_EXECUTION_HOST_ID
      })
      const repo: Repo = {
        id: randomUUID(),
        path: repoPath,
        displayName: name,
        badgeColor: DEFAULT_REPO_BADGE_COLOR,
        ...detected,
        addedAt: Date.now(),
        kind: repoKind,
        ...(repoKind === 'git'
          ? {
              externalWorktreeVisibilityLegacy: false,
              projectHostSetupMethod: 'imported-existing-folder' as const
            }
          : {})
      }

      store.addRepo(repo)
      enqueueMetadata([repo])
      await prepareLocalWorktreeRootForRepo(store, repo)
      invalidateAuthorizedRootsCache()
      notifyReposChanged(mainWindow)
      emitRepoAdded('folder_picker', false, repoKind === 'git')
      return { repo }
    }
  )
}
