import { mkdir, rmdir } from 'node:fs/promises'
import type { LocalGitExecOptions } from '../../../git/refs/resolution/repo-default-base-ref'
import { normalizeSparseDirectories } from '../../../workspaces/creation/sparse-checkout-directories'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { RuntimeManagedWorktreeCreateArgs } from './runtime-managed-worktree-create-types'
import type {
  RemoteFetchResult,
  RemoteTrackingBase
} from '../../repositories/runtime-remote-fetch-controller'
import { staleRemoteTrackingBase } from '../../repositories/runtime-remote-tracking-base-fetch'
import {
  applyDeferredTrackingBaseFallbackIfAbsent,
  type RuntimeLocalWorktreeCreateBase
} from './runtime-local-worktree-create-base'
import { isGeneratedWorktreeCreateName } from '../../../../shared/new-workspace/worktree-create-retry-policy'
import type { WorktreeCreateTimingRecorder } from '../../../workspaces/creation/worktree-create-timing'
import {
  addLocalWorktreeCheckout,
  type LocalWorktreeCheckout,
  type LocalWorktreeCheckoutArgs
} from '../../../workspaces/creation/worktree-create-checkout'
import type { StaleWorktreeBase } from '#shared/worktree/base-refs/stale-worktree-base'
import { runtimePathExists } from '../catalog/runtime-worktree-filesystem'

export type RuntimeLocalBaseRefRefresh = {
  /** Awaits the deferred refresh started before naming, if any; returns why when it failed. */
  finish: (
    checkoutExistingBranch: boolean,
    options?: { skipRequiredBaseSettlement?: boolean }
  ) => Promise<StaleWorktreeBase | undefined>
}

// Refresh cannot change base/name; overlap it with naming's PR lookup, then await before add as desktop does.
export function startRuntimeLocalBaseRefRefresh(args: {
  repoPath: string
  base: RuntimeLocalWorktreeCreateBase
  /** The refresh choosing the base already ran. */
  refreshResult?: RemoteFetchResult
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
  fetchMissingBase: (baseBranch: string, options?: LocalGitExecOptions) => Promise<void>
  timing: WorktreeCreateTimingRecorder
}): RuntimeLocalBaseRefRefresh {
  const { remoteTrackingBase, deferredRefresh } = args.base
  if (remoteTrackingBase && deferredRefresh === 'tracking_ref') {
    const refresh = args.refreshResult
      ? Promise.resolve(args.refreshResult)
      : args.refreshRemoteTrackingBase(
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
          refresh: result,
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
          return staleRemoteTrackingBase(result, remoteTrackingBase, checkoutExistingBranch)
        }
        const fellBack = await (settledFallback ??= settleRequiredBase(result))
        if (fellBack) {
          return undefined
        }
        return staleRemoteTrackingBase(result, remoteTrackingBase, checkoutExistingBranch)
      }
    }
  }
  if (deferredRefresh === 'remote') {
    const remoteFetch = args.fetchMissingBase(args.base.baseBranch, args.localWorktreeGitOptions)
    void remoteFetch.catch(() => undefined)
    return {
      finish: async () => {
        try {
          await args.timing.time('refresh_base_ref', () => remoteFetch)
        } catch {}
        return undefined
      }
    }
  }
  return { finish: async () => undefined }
}

/** Settle the base refresh, then add the checkout from the base it left. */
export async function createRuntimeLocalGitWorktree(
  args: Pick<
    LocalWorktreeCheckoutArgs,
    | 'repo'
    | 'settings'
    | 'workspaceRoot'
    | 'branchName'
    | 'worktreePath'
    | 'checkoutExistingBranch'
    | 'gitOptions'
    | 'rearm'
    | 'timing'
  > & {
    request: RuntimeManagedWorktreeCreateArgs
    taskFolderRootPath?: string
    store: RuntimeStore
    base: RuntimeLocalWorktreeCreateBase
    effectiveSanitizedName?: string
    baseRefRefresh: RuntimeLocalBaseRefRefresh
  }
): Promise<LocalWorktreeCheckout & { sparseDirectories: string[]; staleBase?: StaleWorktreeBase }> {
  const {
    request,
    taskFolderRootPath,
    base,
    effectiveSanitizedName,
    baseRefRefresh,
    store,
    ...checkout
  } = args
  const staleBase = await baseRefRefresh.finish(args.checkoutExistingBranch, {
    skipRequiredBaseSettlement:
      request.branchIntent === 'open-existing-v2' && args.checkoutExistingBranch
  })
  const sparseDirectories = request.sparseCheckout
    ? normalizeSparseDirectories(request.sparseCheckout.directories)
    : []
  if (request.sparseCheckout && sparseDirectories.length === 0) {
    throw new Error('Sparse checkout requires at least one repo-relative directory.')
  }
  const checkoutArgs: LocalWorktreeCheckoutArgs = {
    ...checkout,
    store,
    branchIntent: request.branchIntent,
    requireLocalBranch: request.memberBranches !== undefined,
    baseBranch: base.baseBranch,
    remoteTrackingBase: base.remoteTrackingBase,
    verifiedBase: base.verifiedBase,
    sparseDirectories,
    pushTarget: request.pushTarget,
    generatedNameToRetire:
      request.nameWasGenerated === true &&
      effectiveSanitizedName &&
      isGeneratedWorktreeCreateName(effectiveSanitizedName)
        ? effectiveSanitizedName
        : undefined,
    onCheckoutProgress: undefined,
    allowPreparedCheckout: true,
    pathExists: runtimePathExists
  }
  const added = await addProjectCheckout(checkoutArgs, taskFolderRootPath)
  return { ...added, sparseDirectories, ...(staleBase ? { staleBase } : {}) }
}

async function addProjectCheckout(
  checkout: LocalWorktreeCheckoutArgs,
  taskRoot?: string
): Promise<LocalWorktreeCheckout> {
  if (!checkout.requireLocalBranch || !taskRoot) {
    return addLocalWorktreeCheckout(checkout)
  }
  if (!(await mkdir(taskRoot, { recursive: true }))) {
    throw new Error(`Workspace folder already exists at "${taskRoot}".`)
  }
  try {
    return await addLocalWorktreeCheckout(checkout)
  } catch (error) {
    // Only release our own empty directory. A hook may have left files behind.
    await rmdir(taskRoot).catch(() => undefined)
    throw error
  }
}
