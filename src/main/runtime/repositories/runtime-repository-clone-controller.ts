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
import { invalidateAuthorizedRootsCache } from '../../ipc/worktrees/removal/registered-worktree-roots-cache'
import { getRepoName } from '../../git/repositories/repository-name'
import { prepareLocalWorktreeRootForRepo } from '../../workspaces/creation/worktree-root-preparation'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import { runtimeRepoIsRegistrationCandidate } from '../workspaces/catalog/runtime-worktree-selection'
import { findExtraFolderWorkspaceIds } from '../../workspaces/catalog/folder-workspace-meta-presence'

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
  private readonly cloneOperations = new RepositoryCloneOperations()

  cloneForDevice(
    deviceId: string,
    operationId: string,
    url: string,
    destination: string,
    folderName?: string
  ): Promise<Repo> {
    return this.cloneOperations.run(deviceId, operationId, (cancellation) =>
      this.clone(url, destination, undefined, folderName, cancellation)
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
      { ...args, url: args.url.trim(), destination: args.destination.trim() },
      (pathKeys) =>
        findRegistrationCandidateAt(store, pathKeys, getClonePathComparisonKey, executionHostId),
      LOCAL_EXECUTION_HOST_ID
    )
  }

  async clone(
    ...args: Parameters<RuntimeRepositoryCloneController['cloneWithRegistration']>
  ): Promise<Repo> {
    return (await this.cloneWithRegistration(...args)).repo
  }

  async cloneWithRegistration(
    url: string,
    destination: string,
    executionHostId?: ExecutionHostId | null,
    folderName?: string,
    cancellation?: CloneCancellation
  ): Promise<{ repo: Repo; created: boolean }> {
    if (!this.deps.getStore()) {
      throw new Error('runtime_unavailable')
    }
    const trimmedUrl = url.trim()
    const trimmedDestination = destination.trim()
    if (!trimmedDestination) {
      throw new Error('Clone destination is required')
    }
    const [{ deriveValidatedClonePath }, { runWithResolvedClonePathLock }] = await Promise.all([
      import('../../git/repositories/cloning/repo-clone-path'),
      import('../../git/repositories/cloning/clone-path-lock')
    ])
    const clonePath = deriveValidatedClonePath({
      url: trimmedUrl,
      destination: trimmedDestination,
      folderName
    })
    await refuseWslHostWindowsDrivePath(trimmedDestination)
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
    cancellation?: CloneCancellation
  ): Promise<{ repo: Repo; created: boolean }> {
    const store = this.deps.getStore()
    if (!store) {
      throw new Error('runtime_unavailable')
    }
    const [
      { ensureCloneDestination, getClonePathComparisonKey, getSavedProjectPathKeys },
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
    const findSaved = (): Repo | undefined =>
      findRegistrationCandidateAt(store, savedPathKeys, getClonePathComparisonKey, executionHostId)
    const reused = await reuseSavedCloneTarget(findSaved, trimmedUrl, LOCAL_EXECUTION_HOST_ID)
    cancellation?.signal.throwIfAborted()
    if (reused) {
      cancellation?.seal()
      return { repo: reused, created: false }
    }

    await ensureCloneDestination(trimmedDestination)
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
      const stderr = error instanceof Error ? error.message : String(error)
      throw new Error(`Clone failed: ${getGitCloneFailureMessage(stderr, { clonePath })}`)
    }
    cancellation?.seal()
    if (staged) {
      await publishOrPreserveStagedCloneTarget(staged, clonePath)
    }

    savedPathKeys = await getSavedProjectPathKeys(typedClonePath)
    const finishExisting = async (existing: Repo) => {
      const conversion = await resolveClonedFolderConversion(store, existing)
      const current = findSaved()
      if (!current || current.id !== existing.id || current.path !== existing.path) {
        return undefined
      }
      const convert =
        conversion &&
        isFolderRepo(current) &&
        findExtraFolderWorkspaceIds(current, store.getAllWorktreeMeta()).length === 0
      const updated = convert ? store.updateRepo(current, { kind: 'git', ...conversion }) : null
      // Recloning invalidates cached worktree and authorized-root answers.
      return this.finalizeRegisteredRepo(store, updated ?? current)
    }
    const existing = findSaved()
    const restored = existing && (await finishExisting(existing))
    if (restored) {
      return restored
    }
    // cloneRepo validated and cloned locally; runtime row stamps do not change where files live.
    // Register Git's checkout path so the clone stays its own selected checkout.
    const repoPath = (await inspectGitRepoForRegistrationAsync(clonePath)).rootPath
    const detected = await detectRepoLocalMetadata({
      repoPath,
      kind: 'git',
      executionHostId: LOCAL_EXECUTION_HOST_ID
    })
    // A registration can be replaced while folder conversion yields. Never await after the last empty lookup.
    for (let concurrent = findSaved(); concurrent; concurrent = findSaved()) {
      const registered = await finishExisting(concurrent)
      if (registered) {
        return registered
      }
    }
    const repo: Repo = {
      id: randomUUID(),
      path: repoPath,
      displayName: getRepoName(typedClonePath),
      badgeColor: DEFAULT_REPO_BADGE_COLOR,
      ...(executionHostId != null ? { executionHostId } : {}),
      ...detected,
      addedAt: Date.now(),
      kind: 'git',
      externalWorktreeVisibilityLegacy: false
    }
    store.addRepo(repo)
    return this.finalizeRegisteredRepo(store, repo, true)
  }

  private async finalizeRegisteredRepo(
    store: RuntimeStore,
    repo: Repo,
    created = false
  ): Promise<{ repo: Repo; created: boolean }> {
    await prepareLocalWorktreeRootForRepo(store, repo)
    invalidateAuthorizedRootsCache()
    this.deps.invalidateResolvedWorktrees()
    this.deps.invalidateWorktreeScan(repo.id)
    this.deps.notifyReposChanged()
    return { repo: created ? (store.getRepo(repo.id) ?? repo) : repo, created }
  }
}
