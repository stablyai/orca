import type { BrowserWindow } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { randomUUID } from 'node:crypto'
import { throwIfSignalAborted } from '#shared/concurrency/abort-signal-reason'
import type { Store } from '../../persistence/loading-store/store'
import type { Repo } from '#shared/repository/repo-types'
import { getRepoKind, isFolderRepo } from '#shared/repository/repo-kind'
import { DEFAULT_REPO_BADGE_COLOR } from '#shared/repository/appearance/repo-badge-color'
import { getGitCloneFailureMessage } from '#shared/git/remotes/git-clone-failure-message'
import { gitSpawnAfterWindowsEnvironmentReady } from '../../git/command-runner/git-spawn'
import { promptGuardGitEnv } from '../../git/command-runner/git-environment/git-process-env'
import { reuseSavedCloneTarget } from '../../git/repositories/cloning/saved-clone-target'
import { checkCloneTarget } from '../../git/repositories/cloning/clone-target-check'
import type { CloneTargetArgs, RepoCloneArgs } from '#shared/git/clone/clone-target-check'
import { ensureDirectory } from '../../filesystem/ensure-directory'
import { getRepoName } from '../../git/repositories/repository-name'
import { inspectGitRepoForRegistrationAsync } from '../../git/repositories/discovery/repo-detection'

import {
  claimStagedCloneTarget,
  cloneTargetExists,
  type StagedCloneTarget,
  publishOrPreserveStagedCloneTarget
} from '../../git/repositories/cloning/staged-clone-target'
import {
  type ClaimedCloneTarget,
  cleanupClaimedCloneTarget,
  cloneUrlFromPaste,
  deriveValidatedClonePath,
  getClonePathComparisonKey,
  getSavedProjectPathKeys
} from '../../git/repositories/cloning/repo-clone-path'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '#shared/execution-host/execution-host'
import { admitClonePath } from '../../wsl/host-lifecycle/wsl-offline-project-admission'
import { errorMessage } from '#shared/errors/error-message'
import { detectRepoLocalMetadata } from '../../repository-icons/repo-icon-autodetect'
import { prepareLocalWorktreeRootForRepo } from '../../workspaces/creation/worktree-root-preparation'
import { invalidateAuthorizedRootsCache } from '../../workspaces/authorized-roots/registered-worktree-roots-cache'
import {
  endProjectAdd,
  keepProjectRow,
  startProjectAdd
} from '../../persistence/tracking-repos/project-add-claims'
import { emitRepoAdded } from './repo-added-telemetry'
import { notifyReposChanged } from '../../runtime/events/repos-changed-notification'
import { runWithResolvedClonePathLock } from '../../git/repositories/cloning/clone-path-lock'
import { isHostShuttingDown, onHostShutdown } from '../../host/host-shutdown-state'
import { emitCloneProgressFromText } from './repo-clone-progress'
import { resolveClonedFolderConversion } from '../../workspaces/catalog/folder-repo-git-conversion'
import { findExtraFolderWorkspaceIds } from '../../workspaces/catalog/folder-workspace-meta-presence'
import type { RepositoryMetadataOwner } from '../../workspaces/catalog/imported-folder-project-link'
import {
  abortActiveDesktopClones,
  abortDesktopClonesForShutdown,
  addPendingDesktopCloneController,
  cleanupOwnedDesktopCloneTarget,
  clearActiveDesktopClone,
  clearDesktopCloneGeneration,
  deletePendingDesktopCloneController,
  registerActiveDesktopClone,
  settleDesktopCloneAbortCleanup,
  waitPendingDesktopAbortCleanup,
  type ActiveCloneMetadata
} from './repo-clone-abort-state'

export function registerRepoCloneHandlers(
  mainWindow: BrowserWindow | null,
  store: Store,
  enqueueMetadata: RepositoryMetadataOwner['enqueueRepositoryMetadata'],
  ipc: IpcHandleRegistrar
): void {
  ipc.handle('repos:cloneAbort', async () => {
    abortActiveDesktopClones()
  })
  if (process.platform !== 'win32') {
    onHostShutdown(abortDesktopClonesForShutdown)
  }

  // Remote projects can share this path string without belonging to this clone host.
  const findLocalSaved = (pathKeys: string[], kind?: 'git'): Repo | undefined =>
    store
      .getRepos()
      .find(
        (r) =>
          (!kind || getRepoKind(r) === kind) &&
          pathKeys.includes(getClonePathComparisonKey(r.path)) &&
          getRepoExecutionHostId(r) === LOCAL_EXECUTION_HOST_ID
      )

  const finalizeClonedRepo = async (found: Repo, reused: boolean): Promise<Repo> => {
    const repo = keepProjectRow(store, found)
    await prepareLocalWorktreeRootForRepo(store, repo)
    invalidateAuthorizedRootsCache()
    notifyReposChanged(mainWindow)
    emitRepoAdded('clone_url', reused, true)
    return repo
  }

  ipc.handle('repos:checkCloneTarget', (_event, args: CloneTargetArgs) =>
    checkCloneTarget(args, findLocalSaved, LOCAL_EXECUTION_HOST_ID)
  )

  ipc.handle('repos:clone', async (event, requested: RepoCloneArgs): Promise<Repo> => {
    // Register before the first await so Cancel can abort at any pre-spawn point.
    const pendingController = new AbortController()
    addPendingDesktopCloneController(pendingController)
    // This handler loads on first use, so its shutdown listener may have run already.
    if (process.platform !== 'win32' && isHostShuttingDown()) {
      pendingController.abort()
    }
    let savedPathKeys: string[] = []
    const add = startProjectAdd()
    const findSaved = (kind?: 'git'): Repo | undefined => findLocalSaved(savedPathKeys, kind)
    let repo: Repo
    try {
      const url = await cloneUrlFromPaste(requested.url, requested.destination)
      const args = { ...requested, url }
      const { clonePath, saved } = await admitClonePath(
        store,
        deriveValidatedClonePath(args),
        args.url
      )
      throwIfSignalAborted(pendingController.signal)
      if (saved) {
        emitRepoAdded('clone_url', true, true)
        return saved
      }
      repo = await runWithResolvedClonePathLock(
        clonePath,
        async ({ lockKey, resolvedClonePath, resolvedDestination }) => {
          await waitPendingDesktopAbortCleanup(lockKey, pendingController.signal)
          // Read after the lock with the typed path so symlinked folder projects match by both typed and resolved keys.
          savedPathKeys = await getSavedProjectPathKeys(clonePath)
          const cloneMetadataRef: { current: ActiveCloneMetadata | null } = { current: null }
          let gitTargetPath = resolvedClonePath
          let claimedTarget: ClaimedCloneTarget
          let staged: StagedCloneTarget | null
          let proc: Awaited<ReturnType<typeof gitSpawnAfterWindowsEnvironmentReady>>
          try {
            try {
              const reused = await reuseSavedCloneTarget(
                findSaved,
                args.url,
                LOCAL_EXECUTION_HOST_ID,
                pendingController.signal
              )
              if (reused) {
                emitRepoAdded('clone_url', true, true)
                return keepProjectRow(store, reused)
              }
              throwIfSignalAborted(pendingController.signal)
              await ensureDirectory(resolvedDestination)
              throwIfSignalAborted(pendingController.signal)
              // A failed clone deletes its folder, so clone into one that can hold only Git's files.
              staged = (await cloneTargetExists(resolvedClonePath))
                ? null
                : await claimStagedCloneTarget(resolvedDestination)
              gitTargetPath = staged?.stagingPath ?? resolvedClonePath
              claimedTarget = staged?.claimedTarget ?? {
                canCleanup: false,
                ownedDirectoryIdentity: null
              }
              // Stream progress to avoid execFile buffer limits; --progress also works without a TTY.
              try {
                // Destination cwd enables WSL routing; '--' prevents URL content from becoming Git flags.
                proc = await gitSpawnAfterWindowsEnvironmentReady(
                  ['clone', '--progress', '--', args.url, gitTargetPath],
                  {
                    cwd: resolvedDestination,
                    // Host Git on purpose: the clone makes a new repo no project owns, even inside one.
                    hostGit: true,
                    admissionTier: 'interactive',
                    // Suppress Windows Git Credential Manager OAuth windows during noninteractive cloning (#7652).
                    env: promptGuardGitEnv(),
                    signal: pendingController.signal,
                    // Cancel must also reach Git's transport children, which hold stderr open.
                    detached: process.platform !== 'win32',
                    stdio: ['ignore', 'ignore', 'pipe']
                  }
                )
              } catch (err) {
                await cleanupClaimedCloneTarget(gitTargetPath, claimedTarget)
                throwIfSignalAborted(pendingController.signal)
                const message = errorMessage(err)
                throw new Error(`Clone failed: ${message}`)
              }
            } finally {
              deletePendingDesktopCloneController(pendingController)
            }
            await new Promise<void>((resolve, reject) => {
              const metadata = registerActiveDesktopClone(
                gitTargetPath,
                lockKey,
                claimedTarget,
                proc
              )
              cloneMetadataRef.current = metadata

              let stderrTail = ''
              let settled = false
              proc.stderr!.on('data', (chunk: Buffer) => {
                const text = chunk.toString()
                stderrTail = (stderrTail + text).slice(-4096)
                emitCloneProgressFromText(event.sender, text)
              })

              const finishClone = async (
                code: number | null,
                signal: NodeJS.Signals | null,
                err?: Error
              ) => {
                if (settled) {
                  return
                }
                settled = true
                clearActiveDesktopClone(metadata)

                const cloneSucceeded = !err && code === 0 && !signal
                if (!cloneSucceeded) {
                  // On Windows, stopActiveCloneProcess already awaits in-flight taskkill; false means tree exit is unverifiable, so fail closed and skip recursive deletion.
                  const treeVerified = metadata.treeTerminationVerified
                    ? await metadata.treeTerminationVerified
                    : true
                  if (treeVerified) {
                    await cleanupOwnedDesktopCloneTarget(metadata)
                  }
                }
                if (metadata.abortRequested && !cloneSucceeded) {
                  settleDesktopCloneAbortCleanup(metadata)
                }
                clearDesktopCloneGeneration(metadata)

                if (err) {
                  reject(new Error(`Clone failed: ${err.message}`))
                } else if (code === 0 && !signal) {
                  resolve()
                } else if (metadata.abortRequested || signal === 'SIGTERM') {
                  reject(new Error('Clone aborted'))
                } else {
                  reject(
                    new Error(
                      `Clone failed: ${getGitCloneFailureMessage(stderrTail, { clonePath: resolvedClonePath })}`
                    )
                  )
                }
              }

              proc.on('error', (err) => void finishClone(null, null, err))
              proc.on('close', (code, signal) => void finishClone(code, signal))
            })
            if (staged) {
              await publishOrPreserveStagedCloneTarget(staged, resolvedClonePath)
            }

            // Clone may land in an existing folder project; upgrade it instead of duplicating registration.
            savedPathKeys = await getSavedProjectPathKeys(clonePath)
            const existing = findSaved()
            if (existing) {
              const conversion = await resolveClonedFolderConversion(store, existing)
              const current = findSaved()
              if (
                current &&
                conversion &&
                findExtraFolderWorkspaceIds(current, store.getAllWorktreeMeta()).length === 0 &&
                current.path === existing.path &&
                isFolderRepo(current) &&
                getRepoExecutionHostId(current) === getRepoExecutionHostId(existing)
              ) {
                const updated = store.updateRepo(current, {
                  kind: 'git',
                  ...conversion,
                  projectHostSetupMethod: 'cloned'
                })
                if (updated) {
                  // Folder-to-Git conversion counts as new Git provisioning.
                  return await finalizeClonedRepo(updated, false)
                }
              }
              // Recreating the folder loses its worktree root and invalidates cached authorization.
              if (current) {
                return await finalizeClonedRepo(current, true)
              }
            }

            // Register Git's checkout path so the clone stays its own selected checkout.
            const repoPath = (await inspectGitRepoForRegistrationAsync(resolvedClonePath)).rootPath
            const detected = await detectRepoLocalMetadata({
              repoPath,
              kind: 'git',
              executionHostId: LOCAL_EXECUTION_HOST_ID
            })
            // Another add of the same project can finish during detection.
            const lateWinner = findSaved('git')
            if (lateWinner) {
              return await finalizeClonedRepo(lateWinner, true)
            }
            const repo: Repo = {
              id: randomUUID(),
              path: repoPath,
              displayName: args.displayName?.trim() || getRepoName(clonePath),
              badgeColor: DEFAULT_REPO_BADGE_COLOR,
              ...detected,
              addedAt: Date.now(),
              kind: 'git',
              externalWorktreeVisibilityLegacy: false,
              projectHostSetupMethod: 'cloned'
            }

            store.addRepo(repo)
            return await finalizeClonedRepo(repo, false)
          } finally {
            const metadata = cloneMetadataRef.current
            if (metadata?.abortRequested) {
              settleDesktopCloneAbortCleanup(metadata)
            }
          }
        },
        pendingController.signal
      )
    } finally {
      deletePendingDesktopCloneController(pendingController)
      endProjectAdd(add)
    }
    enqueueMetadata([repo])
    return repo
  })
}
