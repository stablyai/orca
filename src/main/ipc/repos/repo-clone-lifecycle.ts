import { type BrowserWindow, ipcMain } from 'electron'
import type { ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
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
import { invalidateAuthorizedRootsCache } from '../worktrees/removal/registered-worktree-roots-cache'
import { emitRepoAdded } from './repo-added-telemetry'
import { notifyReposChanged } from './repos-changed-notification'
import {
  getCanonicalClonePathLockKey,
  runWithClonePathLock
} from '../../git/repositories/cloning/clone-path-lock'
import { emitCloneProgressFromText } from './repo-clone-progress'
import { resolveClonedFolderConversion } from '../../workspaces/catalog/folder-repo-git-conversion'
import { findExtraFolderWorkspaceIds } from '../../workspaces/catalog/folder-workspace-meta-presence'
import type { RepositoryMetadataOwner } from '../../workspaces/catalog/imported-folder-project-link'

type ActiveCloneMetadata = {
  path: string
  pathKey: string
  claimedTarget: ClaimedCloneTarget
  process: ChildProcess
  abortRequested: boolean
  generation: number
  pendingAbortCleanup: Promise<void> | null
  resolvePendingAbortCleanup: (() => void) | null
}

// Module scope preserves cancellation across macOS window recreation.
let activeClone: ActiveCloneMetadata | null = null
const pendingLocalCloneControllers = new Set<AbortController>()
let nextCloneGeneration = 1
const latestCloneGenerationByPath = new Map<string, number>()
const pendingAbortCleanupByPath = new Map<string, Promise<void>>()

async function cleanupOwnedCloneTarget(metadata: ActiveCloneMetadata): Promise<void> {
  if (
    !metadata.claimedTarget.canCleanup ||
    !metadata.claimedTarget.ownedDirectoryIdentity ||
    latestCloneGenerationByPath.get(metadata.pathKey) !== metadata.generation
  ) {
    return
  }
  // An aborted clone must not delete a newer retry targeting the same path.
  if (
    activeClone &&
    activeClone.process !== metadata.process &&
    activeClone.pathKey === metadata.pathKey
  ) {
    return
  }
  await cleanupClaimedCloneTarget(metadata.path, metadata.claimedTarget)
}

function markCloneAbortCleanupPending(metadata: ActiveCloneMetadata): void {
  if (metadata.resolvePendingAbortCleanup) {
    return
  }
  metadata.pendingAbortCleanup = new Promise<void>((resolve) => {
    metadata.resolvePendingAbortCleanup = resolve
  })
  pendingAbortCleanupByPath.set(metadata.pathKey, metadata.pendingAbortCleanup)
}

function settleCloneAbortCleanup(metadata: ActiveCloneMetadata): void {
  if (pendingAbortCleanupByPath.get(metadata.pathKey) === metadata.pendingAbortCleanup) {
    pendingAbortCleanupByPath.delete(metadata.pathKey)
  }
  metadata.resolvePendingAbortCleanup?.()
  metadata.pendingAbortCleanup = null
  metadata.resolvePendingAbortCleanup = null
}

export function registerRepoCloneHandlers(
  mainWindow: BrowserWindow,
  store: Store,
  enqueueMetadata: RepositoryMetadataOwner['enqueueRepositoryMetadata'],
  ipc: Pick<typeof ipcMain, 'handle'> = ipcMain
): void {
  ipc.handle('repos:cloneAbort', async () => {
    for (const controller of pendingLocalCloneControllers) {
      controller.abort(new Error('Clone aborted'))
    }
    pendingLocalCloneControllers.clear()
    if (activeClone) {
      const clone = activeClone
      clone.abortRequested = true
      markCloneAbortCleanupPending(clone)
      clone.process.kill()
      activeClone = null
    }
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

  ipc.handle('repos:clone', async (_event, args: CloneTargetArgs): Promise<Repo> => {
    const clonePath = deriveValidatedClonePath(args)
    const clonePathKey = await getCanonicalClonePathLockKey(clonePath)
    let savedPathKeys: string[] = []
    const findSaved = (): Repo | undefined => findLocalSaved(savedPathKeys)
    // Register before waiting on the path lock so Cancel can abort queued clones too.
    const pendingController = new AbortController()
    pendingLocalCloneControllers.add(pendingController)
    const repo = await runWithClonePathLock(
      clonePathKey,
      async () => {
        await pendingAbortCleanupByPath.get(clonePathKey)
        // Read after the lock so lookup sees what a queued clone of this path registered.
        savedPathKeys = await getSavedProjectPathKeys(clonePath)
        const cloneMetadataRef: { current: ActiveCloneMetadata | null } = { current: null }
        let claimedTarget: ClaimedCloneTarget
        let proc: Awaited<ReturnType<typeof gitSpawnAfterWindowsEnvironmentReady>>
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
          await ensureCloneDestination(args.destination)
          claimedTarget = await claimCloneTarget(clonePath)
          // Stream progress to avoid execFile buffer limits; --progress also works without a TTY.
          try {
            // Destination cwd enables WSL routing; '--' prevents URL content from becoming Git flags.
            proc = await gitSpawnAfterWindowsEnvironmentReady(
              ['clone', '--progress', '--', args.url, clonePath],
              {
                cwd: args.destination,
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
            await cleanupClaimedCloneTarget(clonePath, claimedTarget)
            const message = err instanceof Error ? err.message : String(err)
            throw new Error(`Clone failed: ${message}`)
          }
        } finally {
          pendingLocalCloneControllers.delete(pendingController)
        }
        await new Promise<void>((resolve, reject) => {
          const generation = nextCloneGeneration++
          latestCloneGenerationByPath.set(clonePathKey, generation)
          const metadata: ActiveCloneMetadata = {
            path: clonePath,
            pathKey: clonePathKey,
            claimedTarget,
            process: proc,
            abortRequested: false,
            generation,
            pendingAbortCleanup: null,
            resolvePendingAbortCleanup: null
          }
          cloneMetadataRef.current = metadata
          activeClone = metadata

          let stderrTail = ''
          let settled = false
          proc.stderr!.on('data', (chunk: Buffer) => {
            const text = chunk.toString()
            stderrTail = (stderrTail + text).slice(-4096)

            // Git progress uses carriage-return fragments, matching the SSH clone parser.
            emitCloneProgressFromText(mainWindow, text)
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
            // Abort-and-retry may already have replaced the active process.
            if (activeClone?.process === proc) {
              activeClone = null
            }

            const cloneSucceeded = !err && code === 0 && !signal
            if (!cloneSucceeded) {
              // Failed-clone cleanup belongs only to the process that created this target.
              await cleanupOwnedCloneTarget(metadata)
            }
            if (metadata.abortRequested && !cloneSucceeded) {
              settleCloneAbortCleanup(metadata)
            }
            if (latestCloneGenerationByPath.get(metadata.pathKey) === metadata.generation) {
              latestCloneGenerationByPath.delete(metadata.pathKey)
            }

            if (err) {
              reject(new Error(`Clone failed: ${err.message}`))
            } else if (signal === 'SIGTERM') {
              reject(new Error('Clone aborted'))
            } else if (code === 0) {
              resolve()
            } else {
              reject(
                new Error(`Clone failed: ${getGitCloneFailureMessage(stderrTail, { clonePath })}`)
              )
            }
          }

          proc.on('error', (err) => {
            void finishClone(null, null, err)
          })

          proc.on('close', (code, signal) => {
            void finishClone(code, signal)
          })
        })

        try {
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
          const repoPath = (await inspectGitRepoForRegistrationAsync(clonePath)).rootPath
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
            settleCloneAbortCleanup(metadata)
          }
        }
      },
      pendingController.signal
    ).finally(() => {
      pendingLocalCloneControllers.delete(pendingController)
    })
    enqueueMetadata([repo])
    return repo
  })
}
