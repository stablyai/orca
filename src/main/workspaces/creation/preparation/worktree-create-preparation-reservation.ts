import type { PreparedCheckoutMissReason } from '../../../../shared/worktree/creation/create-timing-vocabulary'
import type { AddWorktreeOptions } from '../../../git/worktrees/worktree-operation-options'
import { measureRetargetDivergence } from '../../../git/worktrees/creation/worktree-base-divergence'
import { resolveLocalWorktreeBaseRef } from '../../../git/worktrees/creation/worktree-base-ref-probe'
import {
  checkWorktreeCheckoutReuseForBranch,
  type WorktreeCheckoutReuseVerdict
} from '../../../git/worktrees/creation/worktree-checkout-reuse-config'
import { preparationPathKey, selectPreparationForCreate } from './worktree-create-preparation-claim'
import {
  listPreparations,
  takePreparation,
  type PreparationEntry
} from './worktree-create-preparation-pool'
import type { PreparationClaim } from './worktree-create-preparation-claim-registry'

export function canonicalBaseRef(
  repoPath: string,
  baseBranch: string,
  options: AddWorktreeOptions
): Promise<string> {
  return resolveLocalWorktreeBaseRef(repoPath, baseBranch, {
    ...(options.wslDistro ? { wslDistro: options.wslDistro } : {}),
    ...(options.admissionTier ? { admissionTier: options.admissionTier } : {})
  })
}

export type ReservedPreparation = {
  entry: PreparationEntry
  reservation: PreparationClaim
  retargeted: boolean
  canonicalBase: string
}

function branchConfigMissReason(
  verdict: Exclude<WorktreeCheckoutReuseVerdict, 'allow'>
): PreparedCheckoutMissReason {
  if (verdict === 'unverified') {
    console.warn(
      '[worktree-create] could not verify branch checkout config; skipping prepared checkout'
    )
    return 'branch_checkout_config_unverified'
  }
  return 'branch_checkout_config'
}

export async function reservePreparation(
  request: { repoPath: string; workspaceRoot: string; baseBranch: string; branch: string },
  options: AddWorktreeOptions
): Promise<
  | ({ status: 'reserved' } & ReservedPreparation)
  | { status: 'miss'; reason: PreparedCheckoutMissReason }
> {
  const key = {
    repoPathKey: preparationPathKey(request.repoPath),
    workspaceRootKey: preparationPathKey(request.workspaceRoot),
    wslDistro: options.wslDistro ?? '',
    baseBranch: request.baseBranch
  }
  let selection = selectPreparationForCreate(listPreparations(), { ...key, canonicalBase: null })
  if (selection.kind === 'needs-canonical-base') {
    // Re-read after yielding, then select and take synchronously to avoid duplicate claims.
    const canonicalBase = await canonicalBaseRef(request.repoPath, request.baseBranch, options)
    selection = selectPreparationForCreate(listPreparations(), { ...key, canonicalBase })
  }
  if (selection.kind !== 'exact' && selection.kind !== 'retarget') {
    return {
      status: 'miss',
      reason: selection.kind === 'miss' ? selection.reason : 'base_mismatch'
    }
  }
  const probeOptions = {
    ...(options.wslDistro ? { wslDistro: options.wslDistro } : {}),
    ...(options.admissionTier ? { admissionTier: options.admissionTier } : {}),
    ...(options.signal ? { signal: options.signal } : {})
  }
  // Check branch-conditional includes before claiming so a matching branch leaves the prepared checkout intact.
  const branchConfigPromise = checkWorktreeCheckoutReuseForBranch(
    request.repoPath,
    request.branch,
    probeOptions
  )
  const candidate = selection.candidate
  const { canonicalBase } = selection
  if (selection.kind === 'retarget') {
    const [divergence, branchConfigVerdict] = await Promise.all([
      measureRetargetDivergence(
        request.repoPath,
        candidate.canonicalBase,
        canonicalBase,
        probeOptions
      ),
      branchConfigPromise
    ])
    if (branchConfigVerdict !== 'allow') {
      return { status: 'miss', reason: branchConfigMissReason(branchConfigVerdict) }
    }
    if (divergence !== 'within') {
      return {
        status: 'miss',
        reason: divergence === 'exceeded' ? 'retarget_too_divergent' : 'retarget_unverifiable'
      }
    }
    // Recheck after yielding; a different retarget candidate has not passed divergence validation.
    selection = selectPreparationForCreate(listPreparations(), { ...key, canonicalBase })
    if (selection.kind === 'miss' || selection.kind === 'needs-canonical-base') {
      return { status: 'miss', reason: 'base_mismatch' }
    }
    if (selection.kind === 'retarget' && selection.candidate !== candidate) {
      return { status: 'miss', reason: 'base_mismatch' }
    }
  } else {
    const branchConfigVerdict = await branchConfigPromise
    if (branchConfigVerdict !== 'allow') {
      return { status: 'miss', reason: branchConfigMissReason(branchConfigVerdict) }
    }
    selection = selectPreparationForCreate(listPreparations(), { ...key, canonicalBase })
    if (selection.kind !== 'exact') {
      return {
        status: 'miss',
        reason: selection.kind === 'miss' ? selection.reason : 'base_mismatch'
      }
    }
  }
  const entry = selection.candidate
  const reservation = takePreparation(entry, selection.canonicalBase)
  if (!reservation) {
    return { status: 'miss', reason: 'none_armed' }
  }
  return {
    status: 'reserved',
    entry,
    reservation,
    retargeted: selection.kind === 'retarget',
    canonicalBase: selection.canonicalBase
  }
}
