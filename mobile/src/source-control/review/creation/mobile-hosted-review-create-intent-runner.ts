import type { MobileGitStatusHostPayload as MobileGitStatusResult } from '../../git/git-status-reply-schema'
import { translate } from '../../../i18n/mobile-i18n'
import { readMobilePrCreationDefaults } from './mobile-pr-creation-defaults'
import { getMobilePrCreateBlockMessage, getMobilePrCreateSuccessWarning } from './mobile-pr-create'
import {
  createMobileHostedReview as createMobilePr,
  shouldPushBeforeMobileHostedReviewCreate as shouldPushBeforeMobilePrCreate
} from './mobile-hosted-review-service'
import type { MobileHostedReviewPrefill as MobilePrPrefill } from './mobile-hosted-review-service'
import {
  prepareMobileHostedReviewCreateIntent,
  type MobileHostedReviewCreateIntentProgress
} from './mobile-hosted-review-create-intent'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'

type RunInput = {
  branch: string
  title: string
  /** What the user chose in the Create PR sheet; without it the host's prefill decides. */
  fields?: { title: string; body: string; base: string; draft: boolean }
  status: MobileGitStatusResult | null
  commitMessage?: string
  readCommitMessage?: () => string
  onProgress?: (progress: MobileHostedReviewCreateIntentProgress) => void
}

export type MobileHostedReviewCreateIntentRunOutcome =
  | {
      ok: true
      url: string
      warning?: string
      prefill: MobilePrPrefill
      status: MobileGitStatusResult | null
      committed: boolean
    }
  | {
      ok: false
      error: string
      committed?: boolean
      status?: MobileGitStatusResult | null
      commitMessage?: string
    }

export function isMobileHostedReviewCommitFailure(
  outcome: MobileHostedReviewCreateIntentRunOutcome,
  progress: MobileHostedReviewCreateIntentProgress | null
): outcome is Extract<MobileHostedReviewCreateIntentRunOutcome, { ok: false }> & {
  committed: false
} {
  return !outcome.ok && progress === 'committing' && outcome.committed === false
}

export async function runMobileHostedReviewCreateIntent(
  client: RpcClient,
  worktreeId: string,
  input: RunInput
): Promise<MobileHostedReviewCreateIntentRunOutcome> {
  const prepared = await prepareMobileHostedReviewCreateIntent(client, worktreeId, {
    ...input,
    ...(input.fields ? { base: input.fields.base } : {})
  })
  if (!prepared.ok) {
    return prepared
  }

  const blockedMessage = getMobilePrCreateBlockMessage(prepared.prefill, translate)
  if (blockedMessage) {
    return {
      ok: false,
      error: blockedMessage,
      committed: prepared.committed,
      status: prepared.status
    }
  }

  input.onProgress?.('creating_review')
  const body = input.fields?.body ?? prepared.prefill.body
  // The host reads the template only for an empty description.
  const defaults = body.trim() ? null : await readMobilePrCreationDefaults(client, worktreeId)
  const created = await createMobilePr(client, worktreeId, {
    provider: prepared.prefill.provider,
    base: input.fields?.base || prepared.prefill.base,
    head: input.branch,
    title: input.fields?.title.trim() || prepared.prefill.title,
    body,
    draft: input.fields?.draft ?? false,
    useTemplate: defaults?.useTemplate,
    pushBeforeCreate: shouldPushBeforeMobilePrCreate(prepared.prefill)
  })
  if (!created.ok) {
    return {
      ok: false,
      error: created.error,
      committed: prepared.committed,
      status: prepared.status
    }
  }

  return {
    ok: true,
    url: created.url,
    warning: getMobilePrCreateSuccessWarning(created, prepared.prefill.provider),
    prefill: prepared.prefill,
    status: prepared.status,
    committed: prepared.committed
  }
}
