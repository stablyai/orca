import { getRepoRoutingConnectionId } from '../../../shared/execution-host/execution-host'
import { isFolderRepo } from '../../../shared/repository/repo-kind'
import type { Repo } from '../../../shared/repository/repo-types'
import { isFullGitObjectId } from '../../git/refs/resolution/commit-object-ref'
import {
  hasLocalWorktreeBaseRef,
  isTrackingCandidateFallbackUsable,
  resolveExactLocalBranchRef
} from '../../git/worktrees/creation/worktree-base-ref-probe'
import { getDefaultBaseRefAsync as getBaseRefDefault } from '../../git/refs/resolution/repo-default-base-ref'
import { resolveWorktreeCreateBase } from './worktree-create-base'

type WorktreeCreateBaseGitOptions = {
  wslDistro?: string
}

type RemoteTrackingBaseForPrefetch = {
  remote: string
  branch: string
  ref: string
  base: string
}

type WorktreeCreateBasePrefetchRuntime = {
  resolveRemoteTrackingBase: (
    repoPath: string,
    baseBranch: string,
    options?: WorktreeCreateBaseGitOptions
  ) => Promise<RemoteTrackingBaseForPrefetch | null>
  hasRemoteTrackingRef: (
    repoPath: string,
    base: RemoteTrackingBaseForPrefetch,
    options?: WorktreeCreateBaseGitOptions
  ) => Promise<boolean>
  getOrStartRemoteTrackingBaseRefresh: (
    repoPath: string,
    base: RemoteTrackingBaseForPrefetch,
    options?: WorktreeCreateBaseGitOptions
  ) => Promise<{ ok: boolean }>
  fetchRemoteWithCache: (
    repoPath: string,
    remote: string,
    options?: WorktreeCreateBaseGitOptions
  ) => Promise<void>
}

async function prefetchLocalWorktreeCreateBase(
  repo: Repo,
  baseBranch: string | undefined,
  runtime: WorktreeCreateBasePrefetchRuntime,
  options: WorktreeCreateBaseGitOptions,
  prepareLocalCheckout: (base: string, beforeMaterialization?: Promise<void>) => void
): Promise<string | undefined> {
  // Omit options for host-routed calls so the runtime retains its own defaults.
  const optionArgs: [] | [WorktreeCreateBaseGitOptions] = options.wslDistro ? [options] : []
  const resolvedTrackingBaseProbes = new Map<string, RemoteTrackingBaseForPrefetch>()
  const resolvedBaseBranch = await resolveWorktreeCreateBase({
    requestedBaseBranch: baseBranch,
    repoWorktreeBaseRef: repo.worktreeBaseRef,
    resolveDefaultBaseRef: () => getBaseRefDefault(repo.path, ...optionArgs),
    isBaseUsable: async (baseBranchCandidate) => {
      const candidateRemoteBase = await runtime.resolveRemoteTrackingBase(
        repo.path,
        baseBranchCandidate,
        ...optionArgs
      )
      if (candidateRemoteBase) {
        if (await runtime.hasRemoteTrackingRef(repo.path, candidateRemoteBase, ...optionArgs)) {
          // Only cache positive tracking hits so transient misses never suppress a refresh.
          resolvedTrackingBaseProbes.set(baseBranchCandidate, candidateRemoteBase)
          return true
        }
        return isTrackingCandidateFallbackUsable(
          repo.path,
          baseBranchCandidate,
          candidateRemoteBase.ref,
          options
        )
      }
      return hasLocalWorktreeBaseRef(repo.path, baseBranchCandidate, options)
    }
  })
  if (!resolvedBaseBranch) {
    return undefined
  }
  let checkedFullOidMissing = false
  if (isFullGitObjectId(resolvedBaseBranch)) {
    if (await hasLocalWorktreeBaseRef(repo.path, resolvedBaseBranch, options)) {
      return resolvedBaseBranch
    }
    checkedFullOidMissing = true
  }
  const reusedTrackingBase = resolvedTrackingBaseProbes.get(resolvedBaseBranch)
  const remoteTrackingBase =
    reusedTrackingBase ??
    (await runtime.resolveRemoteTrackingBase(repo.path, resolvedBaseBranch, ...optionArgs))
  if (remoteTrackingBase) {
    const hasTrackingRef =
      reusedTrackingBase !== undefined ||
      (await runtime.hasRemoteTrackingRef(repo.path, remoteTrackingBase, ...optionArgs))
    if (hasTrackingRef) {
      const refresh = runtime.getOrStartRemoteTrackingBaseRefresh(
        repo.path,
        remoteTrackingBase,
        ...optionArgs
      )
      // Register during fetch, then materialize the settled base once; offline keeps its local tip.
      const beforeMaterialization = refresh.then(
        () => {},
        () => {}
      )
      prepareLocalCheckout(resolvedBaseBranch, beforeMaterialization)
      await refresh
      return resolvedBaseBranch
    }
    if (await resolveExactLocalBranchRef(repo.path, resolvedBaseBranch, options)) {
      // Exact local branch exists under this spelling; no remote refresh needed.
      return resolvedBaseBranch
    }
    await runtime.getOrStartRemoteTrackingBaseRefresh(repo.path, remoteTrackingBase, ...optionArgs)
    return resolvedBaseBranch
  }
  if (
    !checkedFullOidMissing &&
    (await hasLocalWorktreeBaseRef(repo.path, resolvedBaseBranch, options))
  ) {
    // Local branch and hosted-review refs cannot be refreshed by a broad remote fetch.
    return resolvedBaseBranch
  }

  // Share create's fallback fetch key so it can reuse this work.
  await runtime.fetchRemoteWithCache(repo.path, 'origin', ...optionArgs)
  return resolvedBaseBranch
}

export async function prefetchWorktreeCreateBase(args: {
  repo: Repo
  baseBranch?: string
  runtime: WorktreeCreateBasePrefetchRuntime
  /** Git-host routing; pass {} for host Git. */
  gitOptions: WorktreeCreateBaseGitOptions
  prepareCheckout?: (base: string, beforeMaterialization?: Promise<void>) => Promise<void>
}): Promise<string | undefined> {
  if (isFolderRepo(args.repo)) {
    return undefined
  }
  // An `ssh:` repo is not served here, so there is no ref store to warm.
  if (getRepoRoutingConnectionId(args.repo)) {
    return undefined
  }
  const prepareCheckout = args.prepareCheckout
  let preparation: Promise<void> | undefined
  const prepare = (base: string, beforeMaterialization?: Promise<void>): void => {
    if (!preparation && prepareCheckout) {
      preparation = Promise.resolve().then(() => prepareCheckout(base, beforeMaterialization))
    }
    void preparation?.catch(() => {})
  }
  try {
    const base = await prefetchLocalWorktreeCreateBase(
      args.repo,
      args.baseBranch,
      args.runtime,
      args.gitOptions,
      prepare
    )
    if (base) {
      prepare(base)
    }
    return base
  } finally {
    // Settle speculative work even if refresh fails; Create owns error reporting.
    await preparation?.catch(() => {})
  }
}
