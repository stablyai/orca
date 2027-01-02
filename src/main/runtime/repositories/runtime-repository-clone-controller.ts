import { randomUUID } from 'node:crypto'
import { refuseWslHostWindowsDrivePath } from '../terminal/launch/wsl-host-windows-drive-guard'
import { DEFAULT_REPO_BADGE_COLOR } from '#shared/repository/appearance/repo-badge-color'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import type { Repo } from '#shared/repository/repo-types'
import { getRepoKind, isFolderRepo } from '#shared/repository/repo-kind'
import { getGitCloneFailureMessage } from '#shared/git/remotes/git-clone-failure-message'
import type { CloneTargetArgs, CloneTargetCheck } from '#shared/git/clone/clone-target-check'
import { admitClonePath } from '../../wsl/host-lifecycle/wsl-offline-project-admission'
import { errorMessage } from '#shared/errors/error-message'
import { invalidateAuthorizedRootsCache } from '../../workspaces/authorized-roots/registered-worktree-roots-cache'
import { ensureDirectory, withoutStrayTrailingSpace } from '../../filesystem/ensure-directory'
import { getRepoName } from '../../git/repositories/repository-name'
import { prepareLocalWorktreeRootForRepo } from '../../workspaces/creation/worktree-root-preparation'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import { runtimeRepoIsRegistrationCandidate } from '../workspaces/catalog/runtime-worktree-selection'
import { findExtraFolderWorkspaceIds } from '../../workspaces/catalog/folder-workspace-meta-presence'
import { withoutWin32Namespace } from '../../filesystem/win32-namespaced-project-path'

import {
  RepositoryCloneOperations,
  waitForCloneChildTermination,
  type CloneCancelOutcome,
  type CloneCancellation
} from './repository-clone-operations'

const RUNTIME_CLONE_MAX_ERROR_TAIL_BYTES = 64 * 1024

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
  executionHostId?: ExecutionHostId | null,
  kind?: 'git'
): Repo | undefined {
  return store
    .getRepos()
    .find(
      (repo) =>
        (!kind || getRepoKind(repo) === kind) &&
        pathKeys.includes(getClonePathComparisonKey(repo.path)) &&
        runtimeRepoIsRegistrationCandidate(repo, executionHostId)
    )
}

export class RuntimeRepositoryCloneController {
  private readonly cloneOperations = new RepositoryCloneOperations()

  cloneForDevice(
    deviceId: string,
    operationId: string,
    url: string,
    destination: string,
    folderName?: string
  ): Promise<Repo> {
    return this.cloneOperations.run(deviceId, operationId, (cancellation) =>
      this.clone(url, destination, undefined, folderName, undefined, cancellation)
    )
  }

  cancelForDevice(deviceId: string, operationId: string): Promise<boolean> {
    return this.cloneOperations.cancel(deviceId, operationId)
  }

  cancelForDeviceWithOutcome(deviceId: string, operationId: string): Promise<CloneCancelOutcome> {
    return this.cloneOperations.cancelWithOutcome(deviceId, operationId)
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
      {
        ...args,
        url: args.url.trim(),
        destination: await withoutStrayTrailingSpace(args.destination.trimStart())
      },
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
    displayName?: string,
    cancellation?: CloneCancellation
  ): Promise<Repo> {
    const store = this.deps.getStore()
    if (!store) {
      throw new Error('runtime_unavailable')
    }
    const trimmedDestination = await withoutStrayTrailingSpace(
      withoutWin32Namespace(destination.trimStart())
    )
    if (!trimmedDestination) {
      throw new Error('Clone destination is required')
    }
    const [{ cloneUrlFromPaste, deriveValidatedClonePath }, { runWithResolvedClonePathLock }] =
      await Promise.all([
        import('../../git/repositories/cloning/repo-clone-path'),
        import('../../git/repositories/cloning/clone-path-lock')
      ])
    const trimmedUrl = await cloneUrlFromPaste(url.trim(), trimmedDestination)
    const requestedClonePath = deriveValidatedClonePath({
      url: trimmedUrl,
      destination: trimmedDestination,
      folderName
    })
    await refuseWslHostWindowsDrivePath(trimmedDestination)
    const { clonePath, saved } = await admitClonePath(store, requestedClonePath, trimmedUrl)
    if (saved) {
      cancellation?.seal()
      return saved
    }
    return runWithResolvedClonePathLock(
      clonePath,
      async ({ resolvedDestination, resolvedClonePath }) => {
        if (resolvedDestination !== trimmedDestination) {
          await refuseWslHostWindowsDrivePath(resolvedDestination)
        }
        return this.cloneAfterPathLock(
          trimmedUrl,
          resolvedDestination,
          resolvedClonePath,
          clonePath,
          executionHostId,
          displayName,
          cancellation
        )
      },
      cancellation?.signal
    )
  }

  private async cloneAfterPathLock(
    trimmedUrl: string,
    trimmedDestination: string,
    clonePath: string,
    typedClonePath: string,
    executionHostId?: ExecutionHostId | null,
    displayName?: string,
    cancellation?: CloneCancellation
  ): Promise<Repo> {
    const store = this.deps.getStore()
    if (!store) {
      throw new Error('runtime_unavailable')
    }
    const [
      { getClonePathComparisonKey, getSavedProjectPathKeys },
      {
        CLONE_TARGET_ALREADY_EXISTS_ERROR,
        claimStagedCloneTarget,
        cleanupFailedCloneTargetWithTreeProof,
        cloneTargetExists,
        publishOrPreserveStagedCloneTarget
      },
      { reuseSavedCloneTarget },
      { promptGuardGitEnv },
      { gitExecFileAsync },
      { resolveClonedFolderConversion },
      { inspectGitRepoForRegistrationAsync },
      { detectRepoLocalMetadata }
    ] = await Promise.all([
      import('../../git/repositories/cloning/repo-clone-path'),
      import('../../git/repositories/cloning/staged-clone-target'),
      import('../../git/repositories/cloning/saved-clone-target'),
      import('../../git/command-runner/git-environment/git-process-env'),
      import('../../git/command-runner/git-exec-file'),
      import('../../workspaces/catalog/folder-repo-git-conversion'),
      import('../../git/repositories/discovery/repo-detection'),
      import('../../repository-icons/repo-icon-autodetect')
    ])
    let savedPathKeys = await getSavedProjectPathKeys(typedClonePath)
    const findSaved = (kind?: 'git'): Repo | undefined =>
      findRegistrationCandidateAt(
        store,
        savedPathKeys,
        getClonePathComparisonKey,
        executionHostId,
        kind
      )
    const reused = await reuseSavedCloneTarget(findSaved, trimmedUrl, LOCAL_EXECUTION_HOST_ID)
    cancellation?.signal.throwIfAborted()
    if (reused) {
      cancellation?.seal()
      return reused
    }

    await ensureDirectory(trimmedDestination)
    cancellation?.signal.throwIfAborted()
    const targetExists = await cloneTargetExists(clonePath)
    if (targetExists && cancellation) {
      throw new Error(CLONE_TARGET_ALREADY_EXISTS_ERROR)
    }
    const staged = targetExists ? null : await claimStagedCloneTarget(trimmedDestination)
    const gitTargetPath = staged ? staged.stagingPath : clonePath
    const claimedTarget = staged
      ? staged.claimedTarget
      : { canCleanup: false, ownedDirectoryIdentity: null }
    const treeTermination: { promise: Promise<void> | null; settled: boolean } = {
      promise: null,
      settled: false
    }
    try {
      cancellation?.signal.throwIfAborted()
      await gitExecFileAsync(['clone', '--', trimmedUrl, gitTargetPath], {
        cwd: trimmedDestination,
        // This checkout has no project owner and must use the host's Git.
        hostGit: true,
        admissionTier: 'interactive',
        env: promptGuardGitEnv(),
        allowTruncatedOutput: true,
        maxBuffer: RUNTIME_CLONE_MAX_ERROR_TAIL_BYTES,
        ...(cancellation ? { signal: cancellation.signal } : {}),
        observeTreeTermination: (verified) => {
          treeTermination.promise = verified
          treeTermination.settled = false
          void verified.then(() => {
            if (treeTermination.promise === verified) {
              treeTermination.settled = true
            }
          })
        },
        terminationBarrier: 'wait-for-posix-group'
      })
      cancellation?.signal.throwIfAborted()
    } catch (error) {
      const cancelRequested = cancellation?.signal.aborted ?? false
      if (!cancelRequested) {
        // Late cancellation must not turn failed best-effort cleanup into a success.
        cancellation?.seal()
      }
      await cleanupFailedCloneTargetWithTreeProof({
        gitTargetPath,
        claimedTarget,
        cancelRequested,
        treeTermination,
        waitForTreeTermination: waitForCloneChildTermination,
        onUnconfirmedCancelStop: () => cancellation?.seal(),
        onDelayedCleaned: () => cancellation?.markCleanedUpAfterUnconfirmed()
      })
      cancellation?.signal.throwIfAborted()
      const stderr = errorMessage(error)
      throw new Error(`Clone failed: ${getGitCloneFailureMessage(stderr, { clonePath })}`)
    }
    cancellation?.seal()
    if (staged) {
      await publishOrPreserveStagedCloneTarget(staged, clonePath)
    }

    savedPathKeys = await getSavedProjectPathKeys(typedClonePath)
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
          return this.finalizeRegisteredRepo(store, updated)
        }
      }
      // Recloning replaced the project root; invalidate cached worktree/authorized-root answers from before it returned.
      if (current) {
        return this.finalizeRegisteredRepo(store, current)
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
    // Another add of the same project can finish during detection.
    const lateWinner = findSaved('git')
    if (lateWinner) {
      return this.finalizeRegisteredRepo(store, lateWinner)
    }
    const repo: Repo = {
      id: randomUUID(),
      path: repoPath,
      displayName: displayName?.trim() || getRepoName(typedClonePath),
      badgeColor: DEFAULT_REPO_BADGE_COLOR,
      ...(executionHostId != null ? { executionHostId } : {}),
      ...detected,
      addedAt: Date.now(),
      kind: 'git',
      externalWorktreeVisibilityLegacy: false
    }
    store.addRepo(repo)
    await this.finalizeRegisteredRepo(store, repo)
    return store.getRepo(repo.id) ?? repo
  }

  private async finalizeRegisteredRepo(store: RuntimeStore, repo: Repo): Promise<Repo> {
    await prepareLocalWorktreeRootForRepo(store, repo)
    invalidateAuthorizedRootsCache()
    this.deps.invalidateResolvedWorktrees()
    this.deps.invalidateWorktreeScan(repo.id)
    this.deps.notifyReposChanged()
    return repo
  }
}
