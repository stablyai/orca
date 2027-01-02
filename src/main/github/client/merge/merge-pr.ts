import { invalidateReviewLookupsAfterPRMutation } from '../../pull-requests/refresh/pr-mutation-review-invalidation'
import type { PRConflictSummary } from '#shared/github/pull-requests/pull-request-types'
import { getPRConflictSummary } from '../../pull-requests/conflicts/conflict-summary'
import { ghExecFileAsync } from '../../../git/command-runner/hosted-cli/gh-exec-file'
import { extractExecError } from '../../../git/command-runner/process-capture/exec-error'
import { acquire, release } from '../../execution/github-operation-slots'
import type { LocalGitExecOptions } from '../../repositories/github-repository-identity'
import { resolveGitHubRepoExecution } from '../../repositories/github-api-repository'
import type { GitHubRepositoryIdentity as GitHubApiRepository } from '#shared/github/repositories/repository-identity'
import { mergeGitHubPRStack } from '../../pull-requests/stacks/github-pr-stack-async-merge'
import { githubPRStackExecutionScope, type GhExecOptions } from './../github-exec-scope'
import { detectRepositoryMergeMetadata } from './../detect/repository-merge-metadata'
import type { PullRequestLookupData } from './../lookup/pull-request-lookup-data'
import { getRestPRByNumber, getPRByNumber } from './../lookup/pr-number-lookup'
import { STACK_METADATA_UNAVAILABLE_ERROR } from './../lookup/pr-stack-summary-cache'
import { codeHostFailure } from '#shared/source-control/code-host-failure-copy'
import { errorMessage } from '#shared/errors/error-message'

export const PR_HEAD_MOVED_MERGE_ERROR =
  'This pull request changed since you loaded it. Refresh and review the latest commits before merging.'

// Hosts may write one branch as `main`, `refs/heads/main` or `owner:main`; no branch name holds a colon.
const shortBranchName = (ref: string): string => ref.replace(/^(?:[^:]*:)?(?:refs\/heads\/)?/, '')

// Names no branch: the phone looks for words like 404 or permission in this text.
function mergeTargetMovedError(data: PullRequestLookupData, shownBase: string): string | null {
  const base = data.stack?.baseRefName ?? data.baseRefName
  if (!base || shortBranchName(base) === shortBranchName(shownBase)) {
    return null
  }
  return data.stack
    ? 'This pull request is part of a stack that merges into another branch, together with the pull requests below it. Refresh and check it before merging.'
    : 'This pull request now merges into another branch. Refresh and check it before merging.'
}

// The merge endpoint lets bypass users merge what `gh pr merge` refuses (blocked, behind, conflicts), so unknown states are out too.
const REST_MERGEABLE_STATES = new Set(['CLEAN', 'UNSTABLE', 'HAS_HOOKS'])

/** `shown`: what the caller showed. GitHub refuses the merge if the head moved from `headSha`; one that lands
 *  elsewhere than in `baseRefName` is refused here. */
export async function mergePR(
  repoPath: string,
  prNumber: number,
  method: 'merge' | 'squash' | 'rebase' = 'squash',
  connectionId?: string | null,
  prRepo?: GitHubApiRepository | null,
  shown: { headSha?: string | null; baseRefName?: string | null } = {},
  localGitOptions: LocalGitExecOptions = {}
): Promise<{ ok: true; queued?: boolean } | { ok: false; error: string }> {
  const { headSha: expectedHeadSha, baseRefName: expectedBaseRefName } = shown
  const { ownerRepo, ghOptions } = await resolveGitHubRepoExecution(
    repoPath,
    prRepo,
    connectionId,
    localGitOptions
  )
  if (!ownerRepo) {
    return codeHostFailure('github.repoUnresolved')
  }
  await acquire()
  let concurrencySlotHeld = true
  try {
    let restData: PullRequestLookupData
    try {
      restData = await getRestPRByNumber(ownerRepo, prNumber, ghOptions, {
        requireUsableStackMetadata: true
      })
    } catch (err) {
      const diagnostic = err instanceof SyntaxError ? 'invalid JSON response' : errorMessage(err)
      console.warn(
        `mergePR stack metadata probe failed for ${ownerRepo.owner}/${ownerRepo.repo}#${String(prNumber)}:`,
        diagnostic
      )
      return { ok: false, error: STACK_METADATA_UNAVAILABLE_ERROR }
    }
    if (expectedHeadSha && restData.headRefOid && restData.headRefOid !== expectedHeadSha) {
      return { ok: false, error: PR_HEAD_MOVED_MERGE_ERROR }
    }
    const targetMoved = expectedBaseRefName && mergeTargetMovedError(restData, expectedBaseRefName)
    if (targetMoved) {
      return { ok: false, error: targetMoved }
    }
    if (restData.stack) {
      const mergeMetadata = await detectRepositoryMergeMetadata(
        ownerRepo,
        restData.stack.baseRefName,
        ghOptions,
        githubPRStackExecutionScope(connectionId, localGitOptions)
      )
      release()
      concurrencySlotHeld = false
      const result = await mergeGitHubPRStack({
        repository: ownerRepo,
        prNumber,
        method,
        mergeAction: mergeMetadata.mergeQueueRequired === true ? 'merge_queue' : 'direct_merge',
        headSha: restData.headRefOid,
        ghOptions
      })
      return result
    }
    const mergeBlocker = await getPRMergeBlocker(
      repoPath,
      prNumber,
      ownerRepo,
      ghOptions,
      connectionId,
      localGitOptions,
      expectedBaseRefName
    )
    if (mergeBlocker) {
      return { ok: false, error: mergeBlocker }
    }

    // Deleting the local branch fails while its worktree still has it checked out.
    const args = ['pr', 'merge', String(prNumber), `--${method}`]
    if (ownerRepo) {
      args.push('--repo', `${ownerRepo.owner}/${ownerRepo.repo}`)
    }
    if (expectedHeadSha) {
      args.push('--match-head-commit', expectedHeadSha)
    }
    await ghExecFileAsync(args, ghOptions).catch((err: unknown) => {
      if (
        !expectedHeadSha ||
        !REST_MERGEABLE_STATES.has(restData.mergeStateStatus ?? '') ||
        !/unknown flag:\s*--match-head-commit(?!\S)/.test(extractExecError(err).stderr)
      ) {
        throw err
      }
      // gh before 2.13 has no --match-head-commit; the merge endpoint's `sha` keeps the same fence.
      return ghExecFileAsync(
        [
          'api',
          '-X',
          'PUT',
          `repos/${ownerRepo.owner}/${ownerRepo.repo}/pulls/${prNumber}/merge`,
          '-f',
          `merge_method=${method}`,
          '-f',
          `sha=${expectedHeadSha}`
        ],
        ghOptions
      )
    })
    return { ok: true }
  } catch (err) {
    const message =
      err instanceof Error ? err.message : typeof err === 'string' ? err : 'Unknown error'
    return { ok: false, error: message }
  } finally {
    invalidateReviewLookupsAfterPRMutation(repoPath, connectionId)
    if (concurrencySlotHeld) {
      release()
    }
  }
}

export async function getPRMergeBlocker(
  repoPath: string,
  prNumber: number,
  ownerRepo: GitHubApiRepository | null,
  ghOptions: GhExecOptions,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {},
  expectedBaseRefName?: string | null
): Promise<string | null> {
  if (!ownerRepo) {
    return null
  }

  try {
    const pr = await getPRByNumber(
      ownerRepo,
      prNumber,
      ghOptions,
      githubPRStackExecutionScope(connectionId, localGitOptions)
    )
    if (!pr) {
      return null
    }
    const moved = expectedBaseRefName && mergeTargetMovedError(pr, expectedBaseRefName)
    if (moved) {
      return moved
    }
    if (pr.reviewDecision === 'REVIEW_REQUIRED') {
      return 'This pull request requires review approval before it can be merged.'
    }
    if (pr.reviewDecision === 'CHANGES_REQUESTED') {
      return 'This pull request has requested changes and cannot be merged yet.'
    }
    if (pr.mergeQueueRequired === true) {
      return 'This pull request must be merged through GitHub merge queue. Use Merge when ready instead.'
    }
    // Conflict derivation uses local Git and cannot inspect SSH-backed repositories.
    if (
      connectionId ||
      pr.mergeable !== 'CONFLICTING' ||
      !pr.baseRefName ||
      !pr.baseRefOid ||
      !pr.headRefOid
    ) {
      return null
    }

    const summary = await getPRConflictSummary(
      repoPath,
      pr.baseRefName,
      pr.baseRefOid,
      pr.headRefOid,
      localGitOptions,
      ownerRepo
    )
    return formatMergeConflictBlocker(pr.baseRefName, summary)
  } catch {
    // Advisory conflict diagnostics must not block merging on transient failures.
    return null
  }
}

export function formatMergeConflictBlocker(
  baseRefName: string,
  summary: PRConflictSummary | undefined
): string {
  const heading = 'This pull request has merge conflicts and cannot be merged yet.'
  if (!summary || summary.files.length === 0) {
    return `${heading}\nUpdate the branch with ${baseRefName} and resolve the conflicts before merging.`
  }

  const files = summary.files.map((file) => `- ${file}`).join('\n')
  const behind = `${summary.commitsBehind} commit${summary.commitsBehind === 1 ? '' : 's'} behind ${baseRefName}`
  return `${heading}\n${behind} (base commit: ${summary.baseCommit}).\n\nConflicting files:\n${files}`
}
