import type { LocalGitExecOptions } from '../../../git/refs/resolution/repo-default-base-ref'
import type { WorktreeCreateBaseFallback } from '../../../../shared/worktree/create-types'
import type { BaseBehindUpstream } from '#shared/worktree/base-refs/base-ref'
import {
  probeLocalExactCommitRef,
  probeLocalWorktreeBaseRef,
  verifyExactLocalBranch
} from '../../../git/worktrees/creation/worktree-base-ref-probe'
import type { VerifiedWorktreeBase } from '../../../git/worktrees/worktree-operation-options'
import type { WorktreeCreateTimingRecorder } from '../../../workspaces/creation/worktree-create-timing'
import { resolveRemoteOnlyBase } from '../../repositories/remote-tracking-base-resolution'
import { missingRemoteTrackingBaseError } from '../../repositories/runtime-remote-tracking-base-fetch'
import type {
  RemoteFetchResult,
  RemoteTrackingBase
} from '../../repositories/runtime-remote-fetch-controller'

export type RuntimeLocalWorktreeCreateBase = {
  /** The base the add uses: the request's, or the local branch it fell back to. */
  baseBranch: string
  remoteTrackingBase: RemoteTrackingBase | null
  /** Refresh after naming without changing base: tracking ref if present, otherwise fetch origin, then the recorded remote, for nonlocal bases. */
  deferredRefresh: 'tracking_ref' | 'remote' | null
  baseFallback?: WorktreeCreateBaseFallback
  verifiedBase?: VerifiedWorktreeBase
  /** Advisory only. Never pin a fallback checkout to the commit observed by this probe. */
  behindUpstream?: BaseBehindUpstream
}

export type PreprobedTrackingBase = {
  remoteTrackingBase: RemoteTrackingBase
}

/** Resolve base/fallback before naming so branch reuse and conflict checks see the actual add base. */
export async function resolveRuntimeLocalWorktreeCreateBase(args: {
  repoPath: string
  includeUpstream?: boolean
  baseBranch: string
  localWorktreeGitOptions: LocalGitExecOptions
  allowLocalBaseFallback: boolean
  preprobed?: PreprobedTrackingBase
  resolveRemoteTrackingBase: (
    repoPath: string,
    baseBranch: string,
    options?: LocalGitExecOptions
  ) => Promise<RemoteTrackingBase | null>
  hasRemoteTrackingRef: (
    repoPath: string,
    base: RemoteTrackingBase,
    options?: LocalGitExecOptions
  ) => Promise<boolean>
  fetchMissingBase: (baseBranch: string, options?: LocalGitExecOptions) => Promise<void>
  refreshRemoteTrackingBase: (
    repoPath: string,
    base: RemoteTrackingBase,
    options?: LocalGitExecOptions
  ) => Promise<RemoteFetchResult>
  timing: WorktreeCreateTimingRecorder
}): Promise<RuntimeLocalWorktreeCreateBase> {
  const { repoPath, baseBranch, localWorktreeGitOptions: options, preprobed } = args
  if (preprobed) {
    return {
      baseBranch,
      remoteTrackingBase: preprobed.remoteTrackingBase,
      deferredRefresh: 'tracking_ref'
    }
  }
  const remoteTrackingBase = await args.resolveRemoteTrackingBase(repoPath, baseBranch, options)
  const localOptions = { ...options, includeUpstream: args.includeUpstream }
  if (!remoteTrackingBase) {
    const { usable, verified, behindUpstream } = await probeLocalWorktreeBaseRef(
      repoPath,
      baseBranch,
      localOptions
    )
    let fetchedRemote = false
    const remoteOnly = usable
      ? null
      : await resolveRemoteOnlyBase(
          repoPath,
          baseBranch,
          options,
          (base) => args.refreshRemoteTrackingBase(repoPath, base, options),
          async () => {
            fetchedRemote = true
            await args.fetchMissingBase(baseBranch, options).catch(() => undefined)
          }
        )
    if (remoteOnly) {
      return {
        baseBranch: remoteOnly.base,
        remoteTrackingBase: remoteOnly,
        deferredRefresh: 'tracking_ref'
      }
    }
    return {
      baseBranch,
      remoteTrackingBase: null,
      deferredRefresh: usable || fetchedRemote ? null : 'remote',
      ...(behindUpstream ? { behindUpstream } : {}),
      ...(verified ? { verifiedBase: verified } : {})
    }
  }
  // Avoid probing local fallback refs when the remote-tracking ref is already present.
  if (await args.hasRemoteTrackingRef(repoPath, remoteTrackingBase, options)) {
    return { baseBranch, remoteTrackingBase, deferredRefresh: 'tracking_ref' }
  }
  // Confirm true absence before switching to a local branch so a transient object read error never picks a different branch.
  const initialProbe = await probeLocalExactCommitRef(repoPath, remoteTrackingBase.ref, options)
  if (initialProbe.status === 'present') {
    return { baseBranch, remoteTrackingBase, deferredRefresh: 'tracking_ref' }
  }
  if (initialProbe.status === 'unknown') {
    throw new Error(
      `Could not verify base ref "${baseBranch}". Check your repository and try again.`
    )
  }
  const namedLocal = await verifyExactLocalBranch(repoPath, baseBranch, localOptions)
  if (namedLocal) {
    // Existing exact local branch is the requested base; no fetch or fallback needed.
    return {
      ...namedLocal,
      remoteTrackingBase: null,
      deferredRefresh: null
    }
  }
  const refresh = await args.timing.time('refresh_base_ref', () =>
    args.refreshRemoteTrackingBase(repoPath, remoteTrackingBase, options)
  )
  let trackingRefPresentAfterRefresh =
    refresh.ok && (await args.hasRemoteTrackingRef(repoPath, remoteTrackingBase, options))
  if (refresh.ok && refresh.cached && !trackingRefPresentAfterRefresh) {
    const postCacheProbe = await probeLocalExactCommitRef(repoPath, remoteTrackingBase.ref, options)
    if (postCacheProbe.status === 'present') {
      trackingRefPresentAfterRefresh = true
    } else if (postCacheProbe.status === 'unknown') {
      throw new Error(
        `Could not verify base ref "${baseBranch}". Check your repository and try again.`
      )
    }
  }
  if (!refresh.ok || (refresh.cached && !trackingRefPresentAfterRefresh)) {
    // Try fresh remote first; offline or after a stale cached hit, allow its exact named local branch only with an explicit fallback result.
    const fallbackLocal = args.allowLocalBaseFallback
      ? await verifyExactLocalBranch(repoPath, remoteTrackingBase.branch, localOptions)
      : null
    if (fallbackLocal) {
      return {
        ...fallbackLocal,
        remoteTrackingBase: null,
        deferredRefresh: null,
        baseFallback: { requestedRef: remoteTrackingBase.base, localRef: remoteTrackingBase.branch }
      }
    }
    throw missingRemoteTrackingBaseError(refresh, baseBranch, remoteTrackingBase.remote)
  }
  if (!trackingRefPresentAfterRefresh) {
    throw new Error(`Base ref "${baseBranch}" was not found after fetching.`)
  }
  return { baseBranch, remoteTrackingBase, deferredRefresh: null }
}

/** Revalidate a deferred tracking base after failed/cached refresh; switch to exact local branch only on proven absence. */
export async function applyDeferredTrackingBaseFallbackIfAbsent(args: {
  repoPath: string
  includeUpstream?: boolean
  base: RuntimeLocalWorktreeCreateBase
  remoteTrackingBase: RemoteTrackingBase
  refresh: RemoteFetchResult
  allowLocalBaseFallback?: boolean
  localWorktreeGitOptions: LocalGitExecOptions
}): Promise<boolean> {
  const {
    repoPath,
    base,
    remoteTrackingBase,
    refresh,
    allowLocalBaseFallback,
    localWorktreeGitOptions
  } = args
  const exactProbe = await probeLocalExactCommitRef(
    repoPath,
    remoteTrackingBase.ref,
    localWorktreeGitOptions
  )
  if (exactProbe.status !== 'absent') {
    return false
  }
  const localOptions = { ...localWorktreeGitOptions, includeUpstream: args.includeUpstream }
  const namedLocal = await verifyExactLocalBranch(repoPath, base.baseBranch, localOptions)
  if (namedLocal) {
    Object.assign(base, namedLocal, { remoteTrackingBase: null })
    return true
  }
  if (allowLocalBaseFallback) {
    const fallbackLocal = await verifyExactLocalBranch(
      repoPath,
      remoteTrackingBase.branch,
      localOptions
    )
    if (fallbackLocal) {
      Object.assign(base, fallbackLocal, { remoteTrackingBase: null })
      base.baseFallback = {
        requestedRef: remoteTrackingBase.base,
        localRef: remoteTrackingBase.branch
      }
      return true
    }
  }
  throw missingRemoteTrackingBaseError(refresh, base.baseBranch, remoteTrackingBase.remote)
}
