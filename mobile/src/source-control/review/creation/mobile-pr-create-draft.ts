import { legacyBaseRefSearchResult } from '../../../../../src/shared/worktree/base-refs/base-ref-search-result'
import { translate } from '../../../i18n/mobile-i18n'
import { refusedRpcMessageOrFallback } from '../../../transport/rpc/rpc-refusal-message'
import type { UnvalidatedRpcRequestPort } from '../../../transport/rpc/unvalidated-rpc-request-port'
import { resolveCreateReviewSeedFromCommits } from '../../../../../src/shared/source-control/hosted-review/hosted-review-create-seed'
import {
  hostedReviewBaseForGeneration,
  hostedReviewBaseMatchesHead,
  normalizeCreateReviewBaseSearchResults
} from '../../../../../src/shared/source-control/hosted-review/hosted-review-refs'
import { TEXT_GENERATION_CLIENT_TIMEOUT_MS } from '../../../../../src/shared/text-generation/text-generation-client-timeout'
import type { HostedReviewProvider } from '../../../../../src/shared/source-control/hosted-review/hosted-review-contracts'
import type { MobileGitStatusHostPayload as MobileGitStatusResult } from '../../git/git-status-reply-schema'
import { readMobileSavedBaseRefs } from '../../branches/mobile-branch-base-ref'
import { fetchMobileGitHistory } from '../../history/mobile-git-history'
import type {
  MobileGitHistoryItem,
  MobileGitHistoryResult
} from '../../history/git-history-reply-schema'
import { getMobilePrEligibilityReadiness } from './mobile-open-pr-prefill'
import {
  mobileRepoSelectorFromWorktreeId,
  resolveMobileHostedReviewPrefill as resolveMobilePrPrefill
} from './mobile-hosted-review-service'
import type { MobileHostedReviewPrefill as MobilePrPrefill } from './mobile-hosted-review-service'
import {
  gitCancelGeneratePullRequestFieldsRun,
  gitGeneratePullRequestFieldsRun,
  type MobileGeneratePullRequestFieldsResult
} from '../../git/mobile-git-mutation-operations'
import { repoBaseRefSearchRead } from '../../branches/mobile-repo-base-ref-operations'

export type MobilePrCreateDraft = {
  prefill: MobilePrPrefill
  title: string
  body: string
  base: string
}

const HOSTED_PROVIDERS: readonly HostedReviewProvider[] = [
  'github',
  'gitlab',
  'bitbucket',
  'azure-devops',
  'gitea'
]

// The host's prefill decides provider, base and blockers; the branch's commits seed the text.
export async function loadMobilePrCreateDraft(
  client: UnvalidatedRpcRequestPort,
  worktreeId: string,
  input: { branch: string; status: MobileGitStatusResult | null; commitsAhead?: number | null },
  /** The sheet's opening, once: its reads may start a stopped WSL distro. */
  wakeWslDistro: boolean
): Promise<MobilePrCreateDraft> {
  const readHistory = () =>
    fetchMobileGitHistory(client, worktreeId, undefined, wakeWslDistro).catch(() => null)
  const historyRead = readHistory()
  const base = await readSavedReviewBase(client, worktreeId, input.branch)
  const prefill = await resolveMobilePrPrefill(client, worktreeId, {
    branch: input.branch,
    title: '',
    ...(base ? { base } : {}),
    ...getMobilePrEligibilityReadiness(input.status),
    wakeWslDistro
  })
  // A dropped connection fails both reads; the retry waits for the reconnect.
  // A failed history read still leaves the branch-name seed.
  const eligibilityFailed = prefill.canCreate === undefined
  const history = (await historyRead) ?? (eligibilityFailed ? await readHistory() : null)
  const commits = history
    ? branchCommitsSinceBase(history, input.commitsAhead)
        .toReversed()
        .map((item) => ({ subject: item.subject ?? '', body: commitBody(item.message) }))
    : []
  const seed = resolveCreateReviewSeedFromCommits({
    branch: input.branch,
    eligibility: {
      provider: HOSTED_PROVIDERS.find((value) => value === prefill.provider),
      title: prefill.title,
      body: prefill.body
    },
    commits
  })
  return {
    prefill,
    title: seed.title,
    body: seed.body,
    base: prefill.base
  }
}

// Desktop's order; a base that is this very branch is skipped, so develop can still go into main.
async function readSavedReviewBase(
  client: UnvalidatedRpcRequestPort,
  worktreeId: string,
  branch: string
): Promise<string | undefined> {
  let saved = await readMobileSavedBaseRefs(client, worktreeId)
  if (!saved.complete) {
    saved = await readMobileSavedBaseRefs(client, worktreeId)
  }
  return (
    [saved.worktreeBaseRef, saved.repoBaseRef]
      // The full form can come back as a local branch this clone lacks, and creating saves it.
      .map((ref) => ref?.replace(/^refs\/remotes\/(?=(?:origin|upstream)\/)/, ''))
      .find((ref) => ref && !hostedReviewBaseMatchesHead(ref, branch))
  )
}

function commitBody(message: string | undefined): string {
  if (!message) {
    return ''
  }
  const newline = message.indexOf('\n')
  return newline === -1 ? '' : message.slice(newline + 1).trim()
}

export async function generateMobilePrFields(
  client: UnvalidatedRpcRequestPort,
  worktreeId: string,
  input: { base: string; title: string; body: string; draft: boolean; provider: string }
): Promise<MobileGeneratePullRequestFieldsResult> {
  const provider = HOSTED_PROVIDERS.find((value) => value === input.provider)
  const reply = await gitGeneratePullRequestFieldsRun.request(
    client,
    {
      worktree: `id:${worktreeId}`,
      base: hostedReviewBaseForGeneration(input.base),
      title: input.title,
      body: input.body,
      draft: input.draft,
      ...(provider ? { provider } : {})
    },
    { timeoutMs: TEXT_GENERATION_CLIENT_TIMEOUT_MS }
  )
  try {
    return gitGeneratePullRequestFieldsRun.interpret(reply)
  } catch (error) {
    return {
      success: false,
      error: refusedRpcMessageOrFallback(
        error,
        translate('sourceControl.prCreateDraft.generateFailed', 'Failed to write a description')
      )
    }
  }
}

// The host runs one generation per lane, so an abandoned one would delay the next.
export async function cancelMobilePrFields(
  client: UnvalidatedRpcRequestPort,
  worktreeId: string
): Promise<void> {
  const reply = await gitCancelGeneratePullRequestFieldsRun.request(client, {
    worktree: `id:${worktreeId}`
  })
  gitCancelGeneratePullRequestFieldsRun.interpret(reply)
}

export async function searchMobilePrBaseRefs(
  client: UnvalidatedRpcRequestPort,
  worktreeId: string,
  query: string
): Promise<string[]> {
  const reply = await repoBaseRefSearchRead.request(
    client,
    { repo: mobileRepoSelectorFromWorktreeId(worktreeId), query, limit: 20 },
    { timeoutMs: 30_000 }
  )
  const result = repoBaseRefSearchRead.interpret(reply)
  return normalizeCreateReviewBaseSearchResults(
    result.refDetails ?? (result.refs ?? []).map(legacyBaseRefSearchResult)
  )
}

// The ahead count names the branch's own commits only in linear history; a merge in range means unknown.
export function branchCommitsSinceBase(
  result: MobileGitHistoryResult,
  commitsAhead: number | null | undefined
): MobileGitHistoryItem[] {
  if (commitsAhead == null || result.items.length < commitsAhead) {
    return []
  }
  const commits = result.items.slice(0, commitsAhead)
  return commits.some((item) => item.parentIds.length > 1) ? [] : commits
}
