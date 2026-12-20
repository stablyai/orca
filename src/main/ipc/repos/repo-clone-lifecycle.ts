import type { BrowserWindow } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { randomUUID } from 'node:crypto'
import { throwIfSignalAborted } from '../../../shared/concurrency/abort-signal-reason'
import type { Store } from '../../persistence/loading-store/store'
import type { Repo } from '../../../shared/repository/repo-types'
import { isFolderRepo } from '../../../shared/repository/repo-kind'
import { DEFAULT_REPO_BADGE_COLOR } from '../../../shared/repository/appearance/repo-badge-color'
import { getGitCloneFailureMessage } from '../../../shared/git/remotes/git-clone-failure-message'
import { gitSpawnAfterWindowsEnvironmentReady } from '../../git/command-runner/git-spawn'
import { promptGuardGitEnv } from '../../git/command-runner/git-environment/git-process-env'
import { reuseSavedCloneTarget } from '../../git/repositories/cloning/saved-clone-target'
import { checkCloneTarget } from '../../git/repositories/cloning/clone-target-check'
import type { CloneTargetArgs } from '../../../shared/git/clone/clone-target-check'
import { getRepoName } from '../../git/repositories/repository-name'
import { inspectGitRepoForRegistrationAsync } from '../../git/repositories/discovery/repo-detection'

import {
  type ClaimedCloneTarget,
  cleanupClaimedCloneTarget,
  claimCloneTarget,
  deriveValidatedClonePath,
  ensureCloneDestination,
  getClonePathComparisonKey,
  getSavedProjectPathKeys
} from '../../git/repositories/cloning/repo-clone-path'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../shared/execution-host/execution-host'
import { detectRepoLocalMetadata } from '../../repository-icons/repo-icon-autodetect'
import { prepareLocalWorktreeRootForRepo } from '../../workspaces/creation/worktree-root-preparation'
import { abortWhenRendererGone } from '../renderer-requests/renderer-lifetime-abort'
import { invalidateAuthorizedRootsCache } from '../worktrees/removal/registered-worktree-roots-cache'
import { emitRepoAdded } from './repo-added-telemetry'
import { notifyReposChanged } from './repos-changed-notification'
import { runWithResolvedClonePathLock } from '../../git/repositories/cloning/clone-path-lock'
import { emitCloneProgress, emitCloneProgressFromText } from './repo-clone-progress'
import { resolveClonedFolderConversion } from '../../workspaces/catalog/folder-repo-git-conversion'
import { findExtraFolderWorkspaceIds } from '../../workspaces/catalog/folder-workspace-meta-presence'
import type { RepositoryMetadataOwner } from '../../workspaces/catalog/imported-folder-project-link'
import {
  abortDesktopClone,
  cleanupOwnedDesktopCloneTarget,
  clearDesktopCloneAbortTarget,
  clearDesktopClonePath,
  registerActiveDesktopClone,
  registerPendingDesktopClone,
  settleDesktopCloneAbortCleanup,
  unregisterDesktopClone,
  waitPendingDesktopAbortCleanup,
  type ActiveCloneMetadata
} from './repo-clone-abort-state'

type DesktopCloneArgs = CloneTargetArgs & { cloneId?: string }

function desktopCloneKey(senderId: number, cloneId: string): string {
  if (typeof cloneId !== 'string' || !cloneId) {
    throw new Error('Invalid clone ID')
  }
  return `${senderId}:${cloneId}`
}

export function registerRepoCloneHandlers(
  mainWindow: BrowserWindow | null,
  store: Store,
  enqueueMetadata: RepositoryMetadataOwner['enqueueRepositoryMetadata'],
  ipc: IpcHandleRegistrar
): void {
  ipc.handle('repos:cloneAbort', async (event, cloneId: string) => {
    abortDesktopClone(desktopCloneKey(event.sender.id, cloneId))
  })

  // Remote projects can share this path string without belonging to this clone host.
  const findLocalSaved = (pathKeys: string[]): Repo | undefined =>
    store
      .getRepos()
      .find(
        (r) =>
          pathKeys.includes(getClonePathComparisonKey(r.path)) &&
          getRepoExecutionHostId(r) === LOCAL_EXECUTION_HOST_ID
      )

  const finalizeClonedRepo = async (repo: Repo, reused: boolean): Promise<Repo> => {
    await prepareLocalWorktreeRootForRepo(store, repo)
    invalidateAuthorizedRootsCache()
    notifyReposChanged(mainWindow)
    emitRepoAdded('clone_url', reused, true)
    return repo
  }

  ipc.handle('repos:checkCloneTarget', (_event, args: CloneTargetArgs) =>
    checkCloneTarget(args, findLocalSaved, LOCAL_EXECUTION_HOST_ID)
  )

  ipc.handle('repos:clone', async (event, args: DesktopCloneArgs): Promise<Repo> => {
    // The requesting window may already have closed while the lazy handler loaded.
    if (event.sender.isDestroyed()) {
      throw new Error('Clone aborted')
    }
    const clonePath = deriveValidatedClonePath(args)
    const key = desktopCloneKey(event.sender.id, args.cloneId ?? randomUUID())
    // Register before canonicalization and lock wait so Cancel can abort at any pre-spawn point.
    const pendingController = registerPendingDesktopClone(key)
    const lifetime = abortWhenRendererGone(event.sender)
    lifetime.signal.addEventListener('abort', () => abortDesktopClone(key), { once: true })
    let savedPathKeys: string[] = []
    const findSaved = (): Repo | undefined => findLocalSaved(savedPathKeys)
    let repo: Repo
    try {
      repo = await runWithResolvedClonePathLock(
        clonePath,
        async ({ lockKey, resolvedClonePath, resolvedDestination }) => {
          await waitPendingDesktopAbortCleanup(lockKey, pendingController.signal)
          // Read after the lock with the typed path so symlinked folder projects match by both typed and resolved keys.
          savedPathKeys = await getSavedProjectPathKeys(clonePath)
          const cloneMetadataRef: { current: ActiveCloneMetadata | null } = { current: null }
          let claimedTarget: ClaimedCloneTarget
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
                return reused
              }
              throwIfSignalAborted(pendingController.signal)
              await ensureCloneDestination(resolvedDestination)
              throwIfSignalAborted(pendingController.signal)
              claimedTarget = await claimCloneTarget(resolvedClonePath)
              // Stream progress to avoid execFile buffer limits; --progress also works without a TTY.
              try {
                // Destination cwd enables WSL routing; '--' prevents URL content from becoming Git flags.
                proc = await gitSpawnAfterWindowsEnvironmentReady(
                  ['clone', '--progress', '--', args.url, resolvedClonePath],
                  {
                    cwd: resolvedDestination,
                    // Host Git on purpose: the clone makes a new repo no project owns, even inside one.
                    hostGit: true,
                    admissionTier: 'interactive',
                    // Suppress Windows Git Credential Manager OAuth windows during noninteractive cloning (#7652).
                    env: promptGuardGitEnv(),
                    signal: pendingController.signal,
                    stdio: ['ignore', 'ignore', 'pipe']
                  }
                )
              } catch (err) {
                await cleanupClaimedCloneTarget(resolvedClonePath, claimedTarget)
                throwIfSignalAborted(pendingController.signal)
                const message = err instanceof Error ? err.message : String(err)
                throw new Error(`Clone failed: ${message}`)
              }
            } finally {
              clearDesktopCloneAbortTarget(key)
            }
            await new Promise<void>((resolve, reject) => {
              const metadata = registerActiveDesktopClone(
                key,
                resolvedClonePath,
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
                emitCloneProgressFromText(event.sender, text, args.cloneId)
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
                clearDesktopCloneAbortTarget(key)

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
                clearDesktopClonePath(metadata)

                if (err) {
                  reject(new Error(`Clone failed: ${err.message}`))
                } else if (cloneSucceeded) {
                  if (args.cloneId) {
                    emitCloneProgress(event.sender, args.cloneId, { stage: 'adding' })
                  }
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
            const repo: Repo = {
              id: randomUUID(),
              path: repoPath,
              displayName: getRepoName(clonePath),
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
      lifetime.dispose()
      unregisterDesktopClone(key)
    }
    enqueueMetadata([repo])
    return repo
  })
}
