import { randomUUID } from 'node:crypto'
import { refuseWslHostWindowsDrivePath } from '../terminal/launch/wsl-host-windows-drive-guard'
import { DEFAULT_REPO_BADGE_COLOR } from '../../../shared/repository/appearance/repo-badge-color'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import type { Repo } from '../../../shared/repository/repo-types'
import { isFolderRepo } from '../../../shared/repository/repo-kind'
import { getGitCloneFailureMessage } from '../../../shared/git/remotes/git-clone-failure-message'
import type {
  CloneTargetArgs,
  CloneTargetCheck
} from '../../../shared/git/clone/clone-target-check'
import { runWithGitReadCacheInvalidation } from '../../git/source-control/git-read-cache-invalidation'
import { invalidateAuthorizedRootsCache } from '../../ipc/worktrees/removal/registered-worktree-roots-cache'
import { getRepoName } from '../../git/repositories/repository-name'
import { prepareLocalWorktreeRootForRepo } from '../../workspaces/creation/worktree-root-preparation'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import { runtimeRepoIsRegistrationCandidate } from '../workspaces/catalog/runtime-worktree-selection'
import { findExtraFolderWorkspaceIds } from '../../workspaces/catalog/folder-workspace-meta-presence'

import { RepositoryCloneOperations, type CloneCancellation } from './repository-clone-operations'

type RuntimeRepositoryCloneDependencies = {
  getStore: () => RuntimeStore | null
  invalidateResolvedWorktrees: () => void
  invalidateWorktreeScan: (repoId: string) => void
  notifyReposChanged: () => void
}

// Git runs here; an SSH row with the same path refers to another machine.
function findRegistrationCandidateAt(
  store: RuntimeStore,
  pathKeys: string[],
  getClonePathComparisonKey: (repoPath: string) => string,
  executionHostId?: ExecutionHostId | null
): Repo | undefined {
  return store
    .getRepos()
    .find(
      (repo) =>
        pathKeys.includes(getClonePathComparisonKey(repo.path)) &&
        runtimeRepoIsRegistrationCandidate(repo, executionHostId)
    )
}

export class RuntimeRepositoryCloneController {
  private readonly inFlightByPath = new Map<string, Promise<void>>()
  private readonly cancellable = new RepositoryCloneOperations()

  cloneForDevice(
    deviceId: string,
    operationId: string,
    url: string,
    destination: string,
    folderName?: string
  ): Promise<Repo> {
    return this.cancellable.run(deviceId, operationId, (cancellation) =>
      this.clone(url, destination, undefined, folderName, cancellation)
    )
  }

  cancelForDevice(deviceId: string, operationId: string): Promise<boolean> {
    return this.cancellable.cancel(deviceId, operationId)
  }

  constructor(private readonly deps: RuntimeRepositoryCloneDependencies) {}

  async checkTarget(
    args: CloneTargetArgs,
    executionHostId?: ExecutionHostId | null
  ): Promise<CloneTargetCheck> {
    const store = this.deps.getStore()
    if (!store) {
      throw new Error('runtime_unavailable')
    }
    const [{ checkCloneTarget }, { getClonePathComparisonKey }] = await Promise.all([
      import('../../git/repositories/cloning/clone-target-check'),
      import('../../git/repositories/cloning/repo-clone-path')
    ])
    return checkCloneTarget(
      { ...args, url: args.url.trim(), destination: args.destination.trim() },
      (pathKeys) =>
        findRegistrationCandidateAt(store, pathKeys, getClonePathComparisonKey, executionHostId),
      LOCAL_EXECUTION_HOST_ID
    )
  }

  async clone(
    url: string,
    destination: string,
    executionHostId?: ExecutionHostId | null,
    folderName?: string,
    cancellation?: CloneCancellation
  ): Promise<Repo> {
    if (!this.deps.getStore()) {
      throw new Error('runtime_unavailable')
    }
    const trimmedUrl = url.trim()
    const trimmedDestination = destination.trim()
    if (!trimmedDestination) {
      throw new Error('Clone destination is required')
    }
    const { deriveValidatedClonePath, getClonePathComparisonKey } =
      await import('../../git/repositories/cloning/repo-clone-path')
    const clonePath = deriveValidatedClonePath({
      url: trimmedUrl,
      destination: trimmedDestination,
      folderName
    })
    await refuseWslHostWindowsDrivePath(trimmedDestination)
    const clonePathKey = getClonePathComparisonKey(clonePath)
    const previous = this.inFlightByPath.get(clonePathKey) ?? Promise.resolve()
    let release!: () => void
    const current = new Promise<void>((resolve) => {
      release = resolve
    })
    const tail = previous.then(
      () => current,
      () => current
    )
    this.inFlightByPath.set(clonePathKey, tail)
    try {
      if (cancellation) {
        const { signal } = cancellation
        signal.throwIfAborted()
        let onAbort!: () => void
        try {
          await Promise.race([
            previous,
            new Promise<never>((_resolve, reject) => {
              onAbort = () => reject(signal.reason)
              signal.addEventListener('abort', onAbort, { once: true })
            })
          ])
          signal.throwIfAborted()
        } finally {
          signal.removeEventListener('abort', onAbort)
        }
      } else {
        await previous
      }
      return await runWithGitReadCacheInvalidation(() =>
        this.cloneAfterPathLock(
          trimmedUrl,
          trimmedDestination,
          clonePath,
          executionHostId,
          cancellation
        )
      )
    } finally {
      release()
      // A cancelled waiter can finish before the preceding clone releases the path.
      void tail.then(() => {
        if (this.inFlightByPath.get(clonePathKey) === tail) {
          this.inFlightByPath.delete(clonePathKey)
        }
      })
    }
  }

  private async cloneAfterPathLock(
    trimmedUrl: string,
    trimmedDestination: string,
    clonePath: string,
    executionHostId?: ExecutionHostId | null,
    cancellation?: CloneCancellation
  ): Promise<Repo> {
    const store = this.deps.getStore()
    if (!store) {
      throw new Error('runtime_unavailable')
    }
    const [
      {
        cleanupClaimedCloneTarget,
        claimCloneTarget,
        ensureCloneDestination,
        getClonePathComparisonKey,
        getSavedProjectPathKeys
      },
      { reuseSavedCloneTarget },
      { promptGuardGitEnv },
      { gitExecFileAsync },
      { resolveClonedFolderConversion },
      { inspectGitRepoForRegistrationAsync },
      { detectRepoLocalMetadata }
    ] = await Promise.all([
      import('../../git/repositories/cloning/repo-clone-path'),
      import('../../git/repositories/cloning/saved-clone-target'),
      import('../../git/command-runner/git-environment/git-process-env'),
      import('../../git/command-runner/git-exec-file'),
      import('../../workspaces/catalog/folder-repo-git-conversion'),
      import('../../git/repositories/discovery/repo-detection'),
      import('../../repository-icons/repo-icon-autodetect')
    ])
    let savedPathKeys = await getSavedProjectPathKeys(clonePath)
    const findSaved = (): Repo | undefined =>
      findRegistrationCandidateAt(store, savedPathKeys, getClonePathComparisonKey, executionHostId)
    const reused = await reuseSavedCloneTarget(findSaved, trimmedUrl, LOCAL_EXECUTION_HOST_ID)
    cancellation?.signal.throwIfAborted()
    if (reused) {
      cancellation?.seal()
      return reused
    }

    await ensureCloneDestination(trimmedDestination)
    cancellation?.signal.throwIfAborted()
    const claimedTarget = await claimCloneTarget(clonePath)
    try {
      cancellation?.signal.throwIfAborted()
      if (cancellation && !claimedTarget.canCleanup) {
        throw new Error('The clone folder already exists. Choose a different folder name.')
      }
      await gitExecFileAsync(['clone', '--', trimmedUrl, clonePath], {
        cwd: trimmedDestination,
        // This checkout has no project owner and must use the host's Git.
        hostGit: true,
        admissionTier: 'interactive',
        env: promptGuardGitEnv(),
        ...(cancellation ? { signal: cancellation.signal } : {}),
        terminationBarrier: 'wait-for-posix-group'
      })
      cancellation?.signal.throwIfAborted()
    } catch (error) {
      await cleanupClaimedCloneTarget(clonePath, claimedTarget, cancellation?.signal.aborted)
      cancellation?.signal.throwIfAborted()
      const stderr = error instanceof Error ? error.message : String(error)
      throw new Error(`Clone failed: ${getGitCloneFailureMessage(stderr, { clonePath })}`)
    }
    cancellation?.seal()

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
        runtimeRepoIsRegistrationCandidate(current, executionHostId)
      ) {
        const updated = store.updateRepo(current, { kind: 'git', ...conversion })
        if (updated) {
          await prepareLocalWorktreeRootForRepo(store, updated)
          invalidateAuthorizedRootsCache()
          this.invalidate(updated.id)
          return updated
        }
      }
      // Recloning replaced the project root; invalidate cached worktree/authorized-root answers from before it returned.
      if (current) {
        await prepareLocalWorktreeRootForRepo(store, current)
        invalidateAuthorizedRootsCache()
        this.invalidate(current.id)
        return current
      }
    }
    // cloneRepo validated and cloned locally; runtime row stamps do not change where files live.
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
      ...(executionHostId != null ? { executionHostId } : {}),
      ...detected,
      addedAt: Date.now(),
      kind: 'git',
      externalWorktreeVisibilityLegacy: false
    }
    store.addRepo(repo)
    await prepareLocalWorktreeRootForRepo(store, repo)
    invalidateAuthorizedRootsCache()
    this.invalidate(repo.id)
    return store.getRepo(repo.id) ?? repo
  }

  private invalidate(repoId: string): void {
    this.deps.invalidateResolvedWorktrees()
    this.deps.invalidateWorktreeScan(repoId)
    this.deps.notifyReposChanged()
  }
}
