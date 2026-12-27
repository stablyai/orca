import type {
  GitBranchCompareResult,
  GitBranchCompareSummary
} from '../../../../shared/git/diff/git-diff-compare-types'
import { readBranchCompareHead } from '../../../../shared/git/branches/git-branch-compare-head'
import { resolveWorktreeAddBaseRef } from '../../../../shared/worktree/base-refs/base-ref'
import type { GitRuntimeOptions } from '../../command-runner/git-runtime-options'
import { resolveWorktreeBaseCommitOid } from '../../worktrees/creation/worktree-base-ref-probe'
import { loadBranchChangesThroughCache } from './branch-change-list-cache'
import {
  commitPairDivergences,
  commitPairMergeBases,
  readCommitPairScope,
  rememberCommitPair
} from './commit-pair-cache'
import {
  countCompareDivergence,
  resolveCompareRef,
  resolveMergeBase,
  resolveRefOid
} from './compare-ref-oids'
import {
  isLocalBranchRef,
  readLocalCompareBase,
  resolveLocalCompareBaseOid,
  type LocalCompareBase
} from './local-compare-base'

const BRANCH_COMPARE_FAILED_MESSAGE = 'Failed to load branch compare'

// `rev-parse --verify --quiet` and `merge-base` exit 1 when absent; git's own failures exit 128.
// Stderr is ignored because WSL login-shell wrappers can add noise to it.
function isGitExitOne(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 1
}

export async function getBranchCompare(
  worktreePath: string,
  baseRef: string,
  options: GitRuntimeOptions = {}
): Promise<GitBranchCompareResult> {
  const summary: GitBranchCompareSummary = {
    baseRef,
    baseOid: null,
    compareRef: 'HEAD',
    headOid: null,
    mergeBase: null,
    changedFiles: 0,
    status: 'loading'
  }

  // Never rejects; read alongside ref resolution so cache hits add no latency.
  const pairScopePromise = readCommitPairScope(worktreePath, options)
  let localBase: LocalCompareBase | null = null
  const { compareRef, resolvedBaseRef, headOidResult, baseOidResult } = await readBranchCompareHead(
    {
      readCompareRef: () => resolveCompareRef(worktreePath, options),
      resolveBaseRef: () =>
        // Short remote names can collide with local branches; resolve the qualified ref.
        resolveWorktreeAddBaseRef(baseRef, async (qualifiedRef) => {
          if (!isLocalBranchRef(qualifiedRef)) {
            return (
              (await resolveWorktreeBaseCommitOid(worktreePath, qualifiedRef, options)) !== null
            )
          }
          localBase = await readLocalCompareBase(
            worktreePath,
            qualifiedRef,
            pairScopePromise,
            options
          )
          return localBase !== null
        }),
      readHeadOid: () => resolveRefOid(worktreePath, 'HEAD', options),
      readBaseOid: async (ref) => {
        if (isLocalBranchRef(ref)) {
          localBase ??= await readLocalCompareBase(worktreePath, ref, pairScopePromise, options)
        }
        return localBase
          ? resolveLocalCompareBaseOid(worktreePath, localBase, pairScopePromise, options)
          : resolveRefOid(worktreePath, ref, options)
      }
    }
  )
  summary.compareRef = compareRef
  if (baseOidResult.ok) {
    summary.resolvedBaseRef = resolvedBaseRef
  }

  let headOid = ''
  let baseOid = ''
  if (headOidResult.ok) {
    headOid = headOidResult.oid
    summary.headOid = headOid
  } else {
    if (!isGitExitOne(headOidResult.error)) {
      summary.status = 'error'
      summary.errorMessage =
        headOidResult.error instanceof Error
          ? headOidResult.error.message
          : BRANCH_COMPARE_FAILED_MESSAGE
      return { summary, entries: [] }
    }
    if (baseOidResult.ok) {
      baseOid = baseOidResult.oid
      summary.baseOid = baseOid
      // An unborn branch has no changes to compare.
      summary.changedFiles = 0
      summary.commitsAhead = 0
      summary.commitsBehind = 0
      summary.status = 'ready'
      return { summary, entries: [] }
    }
    summary.status = 'unborn-head'
    summary.errorMessage =
      'This branch does not have a committed HEAD yet, so compare-to-base is unavailable.'
    return { summary, entries: [] }
  }

  if (baseOidResult.ok) {
    baseOid = baseOidResult.oid
    summary.baseOid = baseOid
  } else {
    summary.status = 'invalid-base'
    summary.errorMessage = `Base ref ${baseRef} could not be resolved in this repository.`
    return { summary, entries: [] }
  }

  // Polls re-resolve only the refs; history walks rerun when a tip moves.
  const pairScope = await pairScopePromise
  const rereadPairScope = () => readCommitPairScope(worktreePath, options)
  let mergeBase = ''
  try {
    mergeBase = await rememberCommitPair(
      commitPairMergeBases,
      pairScope,
      rereadPairScope,
      baseOid,
      headOid,
      () => resolveMergeBase(worktreePath, baseOid, headOid, options)
    )
    summary.mergeBase = mergeBase
  } catch (error) {
    if (!isGitExitOne(error)) {
      summary.status = 'error'
      summary.errorMessage = error instanceof Error ? error.message : BRANCH_COMPARE_FAILED_MESSAGE
      return { summary, entries: [] }
    }
    summary.status = 'no-merge-base'
    summary.errorMessage = `This branch and ${baseRef} do not share a merge base, so compare-to-base is unavailable.`
    return { summary, entries: [] }
  }

  try {
    // Git must confirm equal raw tips are the same commit before skipping the reads.
    if (baseOid === headOid && summary.mergeBase === headOid) {
      options.signal?.throwIfAborted()
      summary.commitsAhead = 0
      summary.commitsBehind = 0
      summary.status = 'ready'
      return { summary, entries: [] }
    }

    const [entries, divergence] = await Promise.all([
      loadBranchChangesThroughCache(
        worktreePath,
        pairScope,
        rereadPairScope,
        mergeBase,
        headOid,
        options
      ),
      rememberCommitPair(commitPairDivergences, pairScope, rereadPairScope, baseOid, headOid, () =>
        countCompareDivergence(worktreePath, baseOid, headOid, options)
      )
    ])
    summary.changedFiles = entries.length
    summary.commitsAhead = divergence.ahead
    summary.commitsBehind = divergence.behind
    summary.status = 'ready'
    return { summary, entries }
  } catch (error) {
    summary.status = 'error'
    summary.errorMessage = error instanceof Error ? error.message : BRANCH_COMPARE_FAILED_MESSAGE
    return { summary, entries: [] }
  }
}
