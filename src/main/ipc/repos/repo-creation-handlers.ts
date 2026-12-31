import type { BrowserWindow } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { randomUUID } from 'node:crypto'
import { access, mkdir, readdir } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import type { Store } from '../../persistence/loading-store/store'
import { getRepoKind } from '#shared/repository/repo-kind'
import type { Repo } from '#shared/repository/repo-types'
import type { RepositoryMetadataOwner } from '../../workspaces/catalog/imported-folder-project-link'
import { DEFAULT_REPO_BADGE_COLOR } from '#shared/repository/appearance/repo-badge-color'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '#shared/execution-host/execution-host'
import { ensureDirectory, withoutStrayTrailingSpace } from '../../filesystem/ensure-directory'
import { probeGitAvailability } from '../../git/command-runner/host-routing/git-availability'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { inspectGitRepoForRegistrationAsync } from '../../git/repositories/discovery/repo-detection'
import {
  getClonePathComparisonKey,
  getSavedProjectPathKeys
} from '../../git/repositories/cloning/repo-clone-path'
import { detectRepoLocalMetadata } from '../../repository-icons/repo-icon-autodetect'
import { prepareLocalWorktreeRootForRepo } from '../../workspaces/creation/worktree-root-preparation'
import { keepAddedProject } from '../../persistence/tracking-repos/project-add-claims'
import { invalidateAuthorizedRootsCache } from '../../workspaces/authorized-roots/registered-worktree-roots-cache'
import {
  repoCreateFailure,
  type RepoCreateFailure
} from '#shared/repository/creation/repo-create-failure-copy'
import { errorMessage } from '#shared/errors/error-message'
import { emitRepoAdded } from './repo-added-telemetry'
import { notifyReposChanged } from '../../runtime/events/repos-changed-notification'
import { addLocalRepoFromPath } from './local-repo-registration'
import { restoreOrphanedChats } from '../../runtime/repositories/orphaned-chat-restore'
import { initializeCreatedGitRepo } from '../../runtime/repositories/repository-git-init'
import { getDefaultCreateProjectParent } from '../../runtime/repositories/default-create-project-parent'
import { admitProjectFolder } from '../../wsl/host-lifecycle/wsl-offline-project-admission'
import { withoutWin32Namespace } from '../../filesystem/win32-namespaced-project-path'

type RepoCreateArgs = { parentPath: string; name: string; kind: 'git' | 'folder' }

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
  ipc: IpcHandleRegistrar
): void {
  ipc.handle('repos:isGitAvailable', () => probeLocalGitAvailability())
  ipc.handle('repos:getDefaultCreateProjectParent', () =>
    getDefaultCreateProjectParent(store.getSettings())
  )

  ipc.handle(
    'repos:add',
    async (
      _event,
      args: { path: string; kind?: 'git' | 'folder'; displayName?: string; hidden?: boolean }
    ): Promise<{ repo: Repo; alreadyExisted: boolean } | { error: string }> => {
      const result = await keepAddedProject(store, () =>
        addLocalRepoFromPath(store, args.path, args.kind, args.displayName, {
          hidden: args.hidden
        })
      )
      if ('error' in result) {
        return result
      }
      if (result.alreadyExisted) {
        await prepareLocalWorktreeRootForRepo(store, result.repo)
      } else {
        void restoreOrphanedChats(store, result.repo)
      }
      invalidateAuthorizedRootsCache()
      notifyReposChanged(mainWindow)
      enqueueMetadata([result.repo])
      emitRepoAdded('folder_picker', result.alreadyExisted, result.repo.kind === 'git')
      return { repo: result.repo, alreadyExisted: result.alreadyExisted }
    }
  )

  // An initial commit gives Git projects the HEAD ref needed for worktrees.
  ipc.handle('repos:create', (_event, args: RepoCreateArgs) =>
    keepAddedProject(store, async (): Promise<{ repo: Repo } | RepoCreateFailure> => {
      const name = args.name?.trim() ?? ''
      let parentPath = await withoutStrayTrailingSpace(
        withoutWin32Namespace(args.parentPath?.trimStart() ?? '')
      )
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

      try {
        parentPath = (await admitProjectFolder(store, parentPath, name)).folder
      } catch (err) {
        return { error: errorMessage(err) }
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
          const message = errorMessage(err)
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
          const message = errorMessage(err)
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
          const message = errorMessage(err)
          return repoCreateFailure('createDirectoryFailed', {
            detail: message
          })
        }
      }

      if (repoKind === 'git') {
        const failure = await initializeCreatedGitRepo(targetPath, createdDir)
        if (failure) {
          return failure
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
      // Another add of the same project can finish during detection.
      const lateWinner = store
        .getRepos()
        .find((r) => isTargetRepo(r) && getRepoKind(r) === repoKind)
      if (lateWinner) {
        return { repo: lateWinner }
      }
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
    })
  )
}
