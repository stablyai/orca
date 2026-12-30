import { translate } from '../../i18n/mobile-i18n'
import { refusedRpcMessageOrFallback } from '../../transport/rpc/rpc-refusal-message'
import { getRepoIdFromWorktreeId } from '../../../../src/shared/worktree/id'
import { gitRefTargetsBranchName } from '../../../../src/shared/git/remotes/git-remote-branch-name'
import { isMobileGitUnavailableReply } from '../changes/mobile-git-status'
import {
  repoBaseRefListRead,
  repoDefaultBaseRefRead,
  type MobileDefaultBaseRef
} from './mobile-repo-base-ref-operations'
import type { UnvalidatedRpcRequestPort } from '../../transport/rpc/unvalidated-rpc-request-port'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import { worktreeSummaryRead } from './mobile-worktree-metadata-operations'
import {
  resolveSourceControlBaseRefs,
  reviewSetsSourceControlBaseRef,
  worktreeBaseRefForBranch,
  type SourceControlReviewBase
} from '../../../../src/shared/source-control/decisions/source-control-base-ref-resolution'

// The branch compare also honours desktop's compare-against-upstream setting.
export type MobileBranchCompareTarget = {
  compareAgainstUpstream: boolean
  upstreamName?: string | null
  review?: SourceControlReviewBase | null
}

export async function resolveMobileBranchCompareBaseRef(
  client: UnvalidatedRpcRequestPort,
  worktreeId: string
): Promise<string | null> {
  return (await resolveMobileBranchBaseRefs(baseRefReads(client, worktreeId))).compareBaseRef
}

export type MobileBranchCompareBases = {
  compareBaseRef: string | null
  // Set when compareBaseRef is the review's base: the base to use while that ref is missing on the host.
  missingReviewBaseFallback: string | null
}

export type MobileSavedBaseRefs = {
  // The branch the computer answered for; undefined when it named none.
  branch?: string
  worktreeBaseRef: string | null
  repoBaseRef: string | null
  // False when a request was lost, so the bases it would have named are unknown.
  complete: boolean
}

export async function readMobileSavedBaseRefs(
  client: UnvalidatedRpcRequestPort,
  worktreeId: string,
  // A `worktree.show` reply the caller already asked for, so one open reads the worktree once.
  worktreeShow?: Promise<RpcResponse>
): Promise<MobileSavedBaseRefs> {
  const repoId = getRepoIdFromWorktreeId(worktreeId)
  if (!repoId) {
    return { worktreeBaseRef: null, repoBaseRef: null, complete: true }
  }
  const [worktreeReply, repoReply] = await Promise.all([
    (worktreeShow ?? worktreeSummaryRead.request(client, { worktree: `id:${worktreeId}` })).catch(
      () => null
    ),
    repoBaseRefListRead.request(client, { deferInlineIcons: true }).catch(() => null)
  ])
  const worktree = worktreeReply && worktreeSummaryRead.interpret(worktreeReply)
  const repos = repoReply && repoBaseRefListRead.interpret(repoReply)
  const repo = repos?.accepted
    ? repos.value.find((candidate) => candidate.id === repoId)
    : undefined
  return {
    ...(worktree?.accepted && worktree.value?.branch && { branch: worktree.value.branch }),
    worktreeBaseRef: worktree?.accepted
      ? worktreeBaseRefForBranch(worktree.value?.baseRef, worktree.value?.branch)
      : null,
    repoBaseRef: repo?.worktreeBaseRef?.trim() || null,
    complete: worktreeReply !== null && repoReply !== null
  }
}

/** Who needs the repo default: `rebase` means the compare is settled without it. */
export function mobileDefaultBaseRefNeed(
  saved: MobileSavedBaseRefs,
  compare: MobileBranchCompareTarget | undefined
): 'none' | 'rebase' | 'compare' {
  const pinned = saved.worktreeBaseRef ?? saved.repoBaseRef
  const review = compare?.review
  // The resolver tries the repo base first, so one that already names the review's base settles it.
  const defaultCannotDecide =
    !reviewSetsSourceControlBaseRef({ ...saved, review }) ||
    gitRefTargetsBranchName(saved.repoBaseRef, review?.baseRefName?.trim() ?? '')
  if (pinned && defaultCannotDecide) {
    return 'none'
  }
  return compare?.compareAgainstUpstream && (pinned || compare.upstreamName?.trim())
    ? 'rebase'
    : 'compare'
}

// Desktop's pair: the compare base can be the upstream, while PRs and rebases target the effective base.
export function resolveMobileBaseRefs(
  saved: MobileSavedBaseRefs,
  compare: MobileBranchCompareTarget | undefined,
  defaultBaseRef: string | null
): MobileBranchCompareBases & { effectiveBaseRef: string | null; reviewMovesBase: boolean } {
  const { worktreeBaseRef, repoBaseRef } = saved
  const resolved = resolveSourceControlBaseRefs({
    worktreeBaseRef,
    repoBaseRef,
    defaultBaseRef,
    review: compare?.review,
    compareAgainstUpstream: compare?.compareAgainstUpstream === true,
    upstreamName: compare?.upstreamName
  })
  // A pinned commit stands in for a review base no known remote can name.
  const compareBaseRef = resolved.compareBaseRef ?? worktreeBaseRef
  const effectiveBaseRef = resolved.effectiveBaseRef ?? worktreeBaseRef
  return {
    compareBaseRef,
    missingReviewBaseFallback:
      resolved.savedCompareBaseRef === compareBaseRef ? null : resolved.savedCompareBaseRef,
    effectiveBaseRef,
    reviewMovesBase: effectiveBaseRef !== (worktreeBaseRef ?? repoBaseRef ?? defaultBaseRef)
  }
}

/** Where a branch's bases are read: from the computer, or from what the screens already share. */
export type MobileBaseRefReads = {
  saved: () => Promise<MobileSavedBaseRefs>
  repoDefault: () => Promise<MobileDefaultBaseRef>
}

export function baseRefReads(
  client: UnvalidatedRpcRequestPort,
  worktreeId: string,
  worktreeShow?: Promise<RpcResponse>
): MobileBaseRefReads {
  return {
    saved: () => readMobileSavedBaseRefs(client, worktreeId, worktreeShow),
    repoDefault: () => readMobileDefaultBaseRef(client, worktreeId)
  }
}

export async function resolveMobileBranchBaseRefs(
  reads: MobileBaseRefReads,
  compare?: MobileBranchCompareTarget
): Promise<
  MobileBranchCompareBases & {
    // The host's stopped WSL distro hid the repo default; asking again once it runs may find one.
    defaultBaseRefused: boolean
  }
> {
  const saved = await reads.saved()
  const pinned = saved.worktreeBaseRef ?? saved.repoBaseRef
  const defaultRead =
    mobileDefaultBaseRefNeed(saved, compare) === 'compare'
      ? await reads.repoDefault().catch((error: unknown) => {
          if (pinned) {
            return null
          }
          throw error
        })
      : null
  return {
    ...resolveMobileBaseRefs(saved, compare, defaultRead?.baseRef ?? null),
    defaultBaseRefused: defaultRead?.refused ?? false
  }
}

export async function readMobileDefaultBaseRef(
  client: UnvalidatedRpcRequestPort,
  worktreeId: string
): Promise<MobileDefaultBaseRef> {
  const repoId = getRepoIdFromWorktreeId(worktreeId)
  if (!repoId) {
    return { baseRef: null, refused: false }
  }
  const defaultReply = await repoDefaultBaseRefRead.request(client, { repo: `id:${repoId}` })
  // Inspect the raw refusal to distinguish a missing git capability from an actionable error.
  if (isMobileGitUnavailableReply(defaultReply)) {
    return { baseRef: null, refused: false }
  }
  try {
    return repoDefaultBaseRefRead.interpret(defaultReply)
  } catch (error) {
    throw new Error(
      refusedRpcMessageOrFallback(
        error,
        translate('sourceControl.branchBaseRef.resolveFailed', 'Unable to resolve branch base')
      )
    )
  }
}
