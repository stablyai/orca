import { probeLocalExactCommitRef } from '../../../git/worktrees/creation/worktree-base-ref-probe'
import type { RemoteFetchResult } from '../../../runtime/repositories/runtime-remote-fetch-controller'
import { staleRemoteTrackingBase } from '../../../runtime/repositories/runtime-remote-tracking-base-fetch'
import type { StaleWorktreeBase } from '../../../../shared/worktree/base-refs/stale-worktree-base'
import { canCheckoutExistingLocalBranch } from '../worktree-create-branch'
import {
  findLocalFallbackBase,
  type LocalBaseRefresh,
  type LocalCreateBase,
  type StartedLocalCreateBase
} from './local-create-base'
import type { LocalWorktreeCreate } from './local-create-context'
import type { LocalCreateName } from './local-create-name'

/**
 * Settles the base, and names the checkout again if the branch it adopted is no longer at that base:
 * implicit reuse must never open a branch at the wrong commit.
 */
export async function settleLocalCreateBaseAndName(
  create: LocalWorktreeCreate,
  { base, refresh }: StartedLocalCreateBase,
  name: LocalCreateName,
  nameAgain: (settledBase: LocalCreateBase) => Promise<LocalCreateName>
): Promise<{ base: LocalCreateBase; name: LocalCreateName; staleBase?: StaleWorktreeBase }> {
  if (!refresh) {
    return { base, name }
  }
  const isExplicitReuse = create.args.branchIntent === 'open-existing-v2'
  const settled = await settleLocalCreateBase(
    create,
    base,
    refresh,
    isExplicitReuse && name.checkoutExistingBranch
  )
  const adoptedBranchLeftBase =
    !isExplicitReuse &&
    name.checkoutExistingBranch &&
    !(await canCheckoutExistingLocalBranch(
      create.repo.path,
      name.branchName,
      settled.base.remoteTrackingBase?.ref ?? settled.base.baseBranch,
      create.gitOptions
    ))
  const settledName = adoptedBranchLeftBase ? await nameAgain(settled.base) : name
  return {
    base: settled.base,
    name: settledName,
    staleBase: settled.fellBack
      ? undefined
      : staleRemoteTrackingBase(settled.result, refresh.base, settledName.checkoutExistingBranch)
  }
}

/** Awaits the fetch started before naming and confirms the base still exists. */
async function settleLocalCreateBase(
  create: LocalWorktreeCreate,
  base: LocalCreateBase,
  refresh: LocalBaseRefresh,
  isExplicitLocalCheckout: boolean
): Promise<{ base: LocalCreateBase; result: RemoteFetchResult; fellBack: boolean }> {
  const { repo, runtime, gitOptionArgs } = create
  const { baseBranch } = base
  return create.timing.time('refresh_base_ref', async () => {
    const result = await refresh.promise
    const settled = { base, result, fellBack: false }
    if (isExplicitLocalCheckout) {
      // Explicit local branch checkouts do not need a tracking base; skip fallback/absence throws.
      return settled
    }
    const missingBaseError = (): Error =>
      new Error(
        !result.ok
          ? `Could not refresh base ref "${baseBranch}" from "${refresh.base.remote}". Check your network and try again.`
          : `Base ref "${baseBranch}" was not found after fetching.`
      )
    const trackingRefPresent = (): Promise<boolean> =>
      runtime.remoteFetches.hasRemoteTrackingRef(repo.path, refresh.base, ...gitOptionArgs)
    if (!refresh.hadLocalBaseRef && !result.ok) {
      throw missingBaseError()
    }
    if ((!result.ok || result.cached) && !(await trackingRefPresent())) {
      // Confirm true absence before switching bases so a transient object read error never picks a different branch.
      const { status } = await probeLocalExactCommitRef(
        repo.path,
        refresh.base.ref,
        create.gitExecOptions
      )
      const localBase =
        status === 'absent' && refresh.hadLocalBaseRef
          ? await findLocalFallbackBase(create, baseBranch, refresh.base)
          : null
      if (localBase) {
        return { base: { ...base, ...localBase }, result, fellBack: true }
      }
      if (status === 'absent' || (status === 'unknown' && !refresh.hadLocalBaseRef)) {
        throw missingBaseError()
      }
    }
    if (
      !refresh.hadLocalBaseRef &&
      !(result.ok && result.cached) &&
      !(await trackingRefPresent())
    ) {
      throw missingBaseError()
    }
    return settled
  })
}
