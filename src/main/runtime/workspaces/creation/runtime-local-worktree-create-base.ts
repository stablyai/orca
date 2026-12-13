import type { LocalGitExecOptions } from '../../../git/refs/resolution/repo-default-base-ref'
import type { WorktreeCreateBaseFallback } from '../../../../shared/worktree/create-types'
import {
  probeLocalExactCommitRef,
  probeLocalWorktreeBaseRef,
  resolveExactLocalBranchRef
} from '../../../git/worktrees/creation/worktree-base-ref-probe'
import type { VerifiedWorktreeBase } from '../../../git/worktrees/worktree-operation-options'
import type { WorktreeCreateTimingRecorder } from '../../../workspaces/creation/worktree-create-timing'
import type {
  RemoteFetchResult,
  RemoteTrackingBase
} from '../../repositories/runtime-remote-fetch-controller'
import { staleRemoteTrackingBaseWarning } from '../../repositories/runtime-remote-tracking-base-fetch'

export type RuntimeLocalWorktreeCreateBase = {
  /** The base the add uses: the request's, or the local branch it fell back to. */
  baseBranch: string
  remoteTrackingBase: RemoteTrackingBase | null
  /** Refresh after naming without changing base: tracking ref if present, otherwise fetch origin for nonlocal bases. */
  deferredRefresh: 'tracking_ref' | 'origin' | null
  baseFallback?: WorktreeCreateBaseFallback
  verifiedBase?: VerifiedWorktreeBase
}

export type PreprobedTrackingBase = {
  remoteTrackingBase: RemoteTrackingBase
}

/** Resolve base/fallback before naming so branch reuse and conflict checks see the actual add base. */
export async function resolveRuntimeLocalWorktreeCreateBase(args: {
  repoPath: string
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
  if (!remoteTrackingBase) {
    const { usable, verified } = await probeLocalWorktreeBaseRef(repoPath, baseBranch, options)
    return {
      baseBranch,
      remoteTrackingBase: null,
      deferredRefresh: usable ? null : 'origin',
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
  const namedLocalRef = await resolveExactLocalBranchRef(repoPath, baseBranch, options)
  if (namedLocalRef) {
    // Existing exact local branch is the requested base; no fetch or fallback needed.
    return { baseBranch: namedLocalRef, remoteTrackingBase: null, deferredRefresh: null }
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
    const fallbackLocalRef = args.allowLocalBaseFallback
      ? await resolveExactLocalBranchRef(repoPath, remoteTrackingBase.branch, options)
      : null
    if (fallbackLocalRef) {
      return {
        baseBranch: fallbackLocalRef,
        remoteTrackingBase: null,
        deferredRefresh: null,
        baseFallback: { requestedRef: remoteTrackingBase.base, localRef: remoteTrackingBase.branch }
      }
    }
    throw new Error(
      !refresh.ok
        ? `Could not refresh base ref "${baseBranch}" from "${remoteTrackingBase.remote}". Check your network and try again.`
        : `Base ref "${baseBranch}" was not found after fetching.`
    )
  }
  if (!trackingRefPresentAfterRefresh) {
    throw new Error(`Base ref "${baseBranch}" was not found after fetching.`)
  }
  return { baseBranch, remoteTrackingBase, deferredRefresh: null }
}

/** Revalidate a deferred tracking base after failed/cached refresh; switch to exact local branch only on proven absence. */
export async function applyDeferredTrackingBaseFallbackIfAbsent(args: {
  repoPath: string
  base: RuntimeLocalWorktreeCreateBase
  remoteTrackingBase: RemoteTrackingBase
  refreshOk: boolean
  allowLocalBaseFallback?: boolean
  localWorktreeGitOptions: LocalGitExecOptions
}): Promise<boolean> {
  const {
    repoPath,
    base,
    remoteTrackingBase,
    refreshOk,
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
  const namedLocalRef = await resolveExactLocalBranchRef(
    repoPath,
    base.baseBranch,
    localWorktreeGitOptions
  )
  if (namedLocalRef) {
    base.baseBranch = namedLocalRef
    base.remoteTrackingBase = null
    return true
  }
  if (allowLocalBaseFallback) {
    const fallbackLocalRef = await resolveExactLocalBranchRef(
      repoPath,
      remoteTrackingBase.branch,
      localWorktreeGitOptions
    )
    if (fallbackLocalRef) {
      base.baseBranch = fallbackLocalRef
      base.remoteTrackingBase = null
      base.baseFallback = {
        requestedRef: remoteTrackingBase.base,
        localRef: remoteTrackingBase.branch
      }
      return true
    }
  }
  throw new Error(
    !refreshOk
      ? `Could not refresh base ref "${base.baseBranch}" from "${remoteTrackingBase.remote}". Check your network and try again.`
      : `Base ref "${base.baseBranch}" was not found after fetching.`
  )
}

export type RuntimeLocalBaseRefRefresh = {
  /** Awaits the deferred refresh started before naming, if any; returns a warning when it failed. */
  finish: (
    checkoutExistingBranch: boolean,
    options?: { skipRequiredBaseSettlement?: boolean }
  ) => Promise<string | undefined>
}

// Refresh cannot change base/name; overlap it with naming's PR lookup, then await before add as desktop does.
export function startRuntimeLocalBaseRefRefresh(args: {
  repoPath: string
  base: RuntimeLocalWorktreeCreateBase
  allowLocalBaseFallback?: boolean
  localWorktreeGitOptions: LocalGitExecOptions
  hasRemoteTrackingRef?: (
    repoPath: string,
    base: RemoteTrackingBase,
    options?: LocalGitExecOptions
  ) => Promise<boolean>
  refreshRemoteTrackingBase: (
    repoPath: string,
    base: RemoteTrackingBase,
    options?: LocalGitExecOptions
  ) => Promise<RemoteFetchResult>
  fetchRemote: (repoPath: string, remote: string, options?: LocalGitExecOptions) => Promise<void>
  timing: WorktreeCreateTimingRecorder
}): RuntimeLocalBaseRefRefresh {
  const { remoteTrackingBase, deferredRefresh } = args.base
  if (remoteTrackingBase && deferredRefresh === 'tracking_ref') {
    const refresh = args.refreshRemoteTrackingBase(
      args.repoPath,
      remoteTrackingBase,
      args.localWorktreeGitOptions
    )
    // Handle refresh rejection even if naming throws before finish awaits it.
    void refresh.catch(() => undefined)
    let settledRefresh: Promise<RemoteFetchResult> | null = null
    let settledFallback: Promise<boolean> | null = null
    const awaitRefresh = (): Promise<RemoteFetchResult> =>
      (settledRefresh ??= args.timing.time('refresh_base_ref', () => refresh))
    const settleRequiredBase = async (result: RemoteFetchResult): Promise<boolean> => {
      if (
        (!result.ok || result.cached) &&
        args.hasRemoteTrackingRef &&
        !(await args.hasRemoteTrackingRef(
          args.repoPath,
          remoteTrackingBase,
          args.localWorktreeGitOptions
        ))
      ) {
        // Confirm true absence before switching bases so a transient object read error never picks a different branch.
        return applyDeferredTrackingBaseFallbackIfAbsent({
          repoPath: args.repoPath,
          base: args.base,
          remoteTrackingBase,
          refreshOk: result.ok,
          allowLocalBaseFallback: args.allowLocalBaseFallback,
          localWorktreeGitOptions: args.localWorktreeGitOptions
        })
      }
      return false
    }
    return {
      finish: async (checkoutExistingBranch, options) => {
        const result = await awaitRefresh()
        if (options?.skipRequiredBaseSettlement) {
          return staleRemoteTrackingBaseWarning(result, remoteTrackingBase, checkoutExistingBranch)
        }
        const fellBack = await (settledFallback ??= settleRequiredBase(result))
        if (fellBack) {
          return undefined
        }
        return staleRemoteTrackingBaseWarning(result, remoteTrackingBase, checkoutExistingBranch)
      }
    }
  }
  if (deferredRefresh === 'origin') {
    const originFetch = args.fetchRemote(args.repoPath, 'origin', args.localWorktreeGitOptions)
    void originFetch.catch(() => undefined)
    return {
      finish: async () => {
        try {
          await args.timing.time('refresh_base_ref', () => originFetch)
        } catch {}
        return undefined
      }
    }
  }
  return { finish: async () => undefined }
}
