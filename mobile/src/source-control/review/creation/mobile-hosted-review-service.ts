import { translate } from '../../../i18n/mobile-i18n'
import { lostWriteText } from '../../../query/offline-refusal'
import type { MobileHostedReviewEligibilityReply } from './hosted-review-reply-schema'
import { getRepoIdFromWorktreeId } from '../../../../../src/shared/worktree/id'
import type { RpcSendParams } from '../../../../../src/shared/rpc-contract/rpc-send-params'
import { hostedReviewProviderSupportsDraft } from '../../../../../src/shared/source-control/hosted-review/hosted-review-contracts'
import { refusedRpcMessageOrFallback } from '../../../transport/rpc/rpc-refusal-message'
import { hostedReviewCopy } from './hosted-review-copy'
import {
  hostedReviewCreateFailureDetail,
  hostedReviewCreateFailureText
} from './hosted-review-create-failure-text'
import {
  hostedReviewCreateRun,
  hostedReviewEligibilityRead,
  sendMobileHostedReviewCreate,
  type MobileHostedReviewCreateReply
} from './mobile-hosted-review-operations'
import { pushMobileHostedReviewBranch } from './mobile-hosted-review-git-preparation'
import { linkMobileHostedReview } from './mobile-pr-link'
import type { UnvalidatedRpcRequestPort } from '../../../transport/rpc/unvalidated-rpc-request-port'

// Mobile ids combine repo::path; hosted-review RPCs need separate selectors.
export function mobileRepoSelectorFromWorktreeId(worktreeId: string): string {
  return `id:${getRepoIdFromWorktreeId(worktreeId)}`
}

export type MobileHostedReviewEligibilityInput = {
  branch: string
  base?: string | null
  hasUncommittedChanges?: boolean
  hasUpstream?: boolean
  ahead?: number
  behind?: number
  linkedGitHubPR?: number | null
  linkedGitLabMR?: number | null
  /** Opening or submitting Create PR may start a stopped WSL distro. */
  wakeWslDistro?: boolean
  /** Read the repo's review template as the body. */
  includeTemplate?: boolean
}

export async function fetchMobileHostedReviewEligibility(
  client: UnvalidatedRpcRequestPort,
  worktreeId: string,
  input: MobileHostedReviewEligibilityInput
): Promise<MobileHostedReviewEligibilityReply | null> {
  const reply = await hostedReviewEligibilityRead.request(client, {
    repo: mobileRepoSelectorFromWorktreeId(worktreeId),
    worktree: `id:${worktreeId}`,
    branch: input.branch,
    base: input.base ?? null,
    ...(input.hasUncommittedChanges !== undefined
      ? { hasUncommittedChanges: input.hasUncommittedChanges }
      : {}),
    ...(input.hasUpstream !== undefined ? { hasUpstream: input.hasUpstream } : {}),
    ...(input.ahead !== undefined ? { ahead: input.ahead } : {}),
    ...(input.behind !== undefined ? { behind: input.behind } : {}),
    linkedGitHubPR: input.linkedGitHubPR ?? null,
    linkedGitLabMR: input.linkedGitLabMR ?? null,
    ...(input.wakeWslDistro ? { wakeWslDistro: true } : {}),
    ...(input.includeTemplate ? { includeTemplate: true } : {})
  })
  const eligibility = hostedReviewEligibilityRead.interpret(reply)
  return eligibility.accepted ? eligibility.value : null
}

export type MobileHostedReviewPrefill = {
  // Round-trip the host’s provider token without narrowing.
  provider: string
  base: string
  title: string
  body: string
  projectDefaults?: MobileHostedReviewEligibilityReply['projectDefaults']
  canCreate?: boolean
  // Newer hosts may publish routing tokens beyond shared closed unions.
  blockedReason?: string | null
  nextAction?: string | null
  // Mobile lacks independent review-lookup signals; unavailable lookup must also block Push & Create.
  reviewLookupOutcome?: string
}

export async function resolveMobileHostedReviewPrefill(
  client: UnvalidatedRpcRequestPort,
  worktreeId: string,
  args: {
    branch: string | undefined
    title: string
    base?: string
    hasUncommittedChanges?: boolean
    hasUpstream?: boolean
    ahead?: number
    behind?: number
    /** Opening Create PR or submitting it, once per act; a reconnect's re-read stays passive. */
    wakeWslDistro: boolean
    includeTemplate?: boolean
  }
): Promise<MobileHostedReviewPrefill> {
  const fallback: MobileHostedReviewPrefill = {
    provider: 'github',
    base: args.base || '',
    title: args.title,
    body: ''
  }
  if (!args.branch) {
    return { ...fallback, canCreate: false, blockedReason: 'detached_head', nextAction: null }
  }
  try {
    const eligibility = await fetchMobileHostedReviewEligibility(client, worktreeId, {
      branch: args.branch,
      ...(args.base ? { base: args.base } : {}),
      hasUncommittedChanges: args.hasUncommittedChanges,
      hasUpstream: args.hasUpstream,
      ahead: args.ahead,
      behind: args.behind,
      wakeWslDistro: args.wakeWslDistro,
      includeTemplate: args.includeTemplate
    })
    if (!eligibility) {
      // Unresolved eligibility is not canCreate: false; use unavailable copy instead of claiming the branch is unready.
      return {
        ...fallback,
        blockedReason: null,
        nextAction: null,
        reviewLookupOutcome: 'unavailable'
      }
    }
    return {
      provider: eligibility.provider,
      base: eligibility.defaultBaseRef || fallback.base,
      title: eligibility.title || args.title,
      body: eligibility.body || '',
      projectDefaults: eligibility.projectDefaults,
      canCreate: eligibility.canCreate,
      blockedReason: eligibility.blockedReason,
      nextAction: eligibility.nextAction,
      reviewLookupOutcome: eligibility.reviewLookupOutcome
    }
  } catch {
    return {
      ...fallback,
      blockedReason: null,
      nextAction: null,
      reviewLookupOutcome: 'unavailable'
    }
  }
}

export function shouldPushBeforeMobileHostedReviewCreate(
  prefill: Pick<MobileHostedReviewPrefill, 'blockedReason'>
): boolean {
  return prefill.blockedReason === 'needs_push'
}

type MobileHostedReviewCreateInput = {
  provider: string
  base: string
  head?: string
  title: string
  body: string
  draft: boolean
  useTemplate?: boolean
  pushBeforeCreate?: boolean
}

function buildMobileHostedReviewCreateParams(
  worktreeId: string,
  input: MobileHostedReviewCreateInput
): RpcSendParams<'hostedReview.create'> {
  return {
    repo: mobileRepoSelectorFromWorktreeId(worktreeId),
    worktree: `id:${worktreeId}`,
    provider: input.provider,
    base: input.base.trim(),
    ...(input.head && input.head.trim().length > 0 ? { head: input.head.trim() } : {}),
    title: input.title.trim(),
    // Why: leading indentation is Markdown (an indented code block), so only the emptiness check trims.
    ...(input.body.trim().length > 0 ? { body: input.body } : {}),
    draft: input.draft && hostedReviewProviderSupportsDraft(input.provider),
    ...(input.useTemplate !== undefined ? { useTemplate: input.useTemplate } : {})
  }
}

export type MobileHostedReviewCreateOutcome =
  | { ok: true; url: string; number?: number; existing?: boolean; linkError?: string }
  | { ok: false; error: string }

// The form intentionally uses one actionable fallback for all push failures.
async function pushMobileBranchBeforeCreate(
  client: UnvalidatedRpcRequestPort,
  worktreeId: string
): Promise<{ ok: true } | { ok: false; error: string }> {
  const error = translate(
    'sourceControl.hostedReviewService.pushBeforeCreateFailed',
    'Push failed. Resolve the push error, then try again.'
  )
  const pushed = await pushMobileHostedReviewBranch(client, { worktree: `id:${worktreeId}` }, error)
  return pushed.ok ? { ok: true } : { ok: false, error }
}

function formatMobileHostedReviewCreateError(
  result: MobileHostedReviewCreateReply,
  pushed: boolean,
  provider: MobileHostedReviewCreateInput['provider']
): string {
  if (result.ok) {
    return ''
  }
  if (!pushed) {
    return hostedReviewCreateFailureText(result, provider, translate)
  }
  const prefix = provider === 'gitlab' ? /^Create MR failed:\s*/i : /^Create PR failed:\s*/i
  return translate(
    'sourceControl.hostedReviewCreate.pushSucceeded',
    'Push succeeded, but {{shortLabel}} creation failed: {{error}}',
    {
      shortLabel: hostedReviewCopy(provider, translate).shortLabel,
      error: hostedReviewCreateFailureDetail(result, translate) ?? result.error.replace(prefix, '')
    }
  )
}

async function finishMobileHostedReviewCreateSuccess(
  client: UnvalidatedRpcRequestPort,
  worktreeId: string,
  input: MobileHostedReviewCreateInput,
  result: { number: number; url: string },
  existing?: boolean
): Promise<MobileHostedReviewCreateOutcome> {
  const baseRef = input.base.trim()
  const linked = await linkMobileHostedReview(client, worktreeId, input.provider, result.number, {
    // Persist the submitted base; mobile cannot infer the new review’s target from renderer cache.
    baseRef
  })
  return {
    ok: true,
    url: result.url,
    number: result.number,
    ...(existing ? { existing: true } : {}),
    ...(linked.ok ? {} : { linkError: linked.error })
  }
}

export async function createMobileHostedReview(
  client: UnvalidatedRpcRequestPort,
  worktreeId: string,
  input: MobileHostedReviewCreateInput
): Promise<MobileHostedReviewCreateOutcome> {
  let pushed = false
  try {
    if (input.pushBeforeCreate) {
      const push = await pushMobileBranchBeforeCreate(client, worktreeId)
      if (!push.ok) {
        return push
      }
      pushed = true
    }
    const reply = await sendMobileHostedReviewCreate(
      client,
      buildMobileHostedReviewCreateParams(worktreeId, input)
    )
    let result: MobileHostedReviewCreateReply
    try {
      result = hostedReviewCreateRun.interpret(reply)
    } catch (error) {
      return {
        ok: false,
        error: refusedRpcMessageOrFallback(
          error,
          translate(
            'sourceControl.hostedReviewService.createFailed',
            'Failed to create pull request'
          )
        )
      }
    }
    if (result.ok) {
      return finishMobileHostedReviewCreateSuccess(client, worktreeId, input, result)
    }
    if (result.existingReview?.url) {
      const number = result.existingReview.number
      if (!number) {
        return {
          ok: true,
          url: result.existingReview.url,
          existing: true
        }
      }
      return finishMobileHostedReviewCreateSuccess(
        client,
        worktreeId,
        input,
        { number, url: result.existingReview.url },
        true
      )
    }
    return {
      ok: false,
      error:
        formatMobileHostedReviewCreateError(result, pushed, input.provider) ||
        translate('sourceControl.hostedReviewService.createFailed', 'Failed to create pull request')
    }
  } catch (err) {
    // Inline creation must display transport errors instead of leaking rejected promises.
    return {
      ok: false,
      error:
        lostWriteText(err) ??
        (err instanceof Error
          ? err.message
          : translate(
              'sourceControl.hostedReviewService.createFailed',
              'Failed to create pull request'
            ))
    }
  }
}
