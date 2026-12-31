import { translate } from '../../i18n/mobile-i18n'
import type { UnvalidatedRpcRequestPort } from '../../transport/rpc/unvalidated-rpc-request-port'
import { refusedRpcMessageOrFallback } from '../../transport/rpc/rpc-refusal-message'
import {
  baseRefReads,
  resolveMobileBranchBaseRefs,
  type MobileBranchCompareBases
} from './mobile-branch-base-ref'
import { gitBranchCompareRead } from '../git/mobile-git-read-operations'
import { isMobileGitUnavailableReply } from '../changes/mobile-git-status'
import type { MobileGitBranchCompareReply } from './git-compare-reply-schema'

export type BranchCompareOutcome =
  | { readonly kind: 'ready'; readonly result: MobileGitBranchCompareReply }
  | { readonly kind: 'unavailable' }
  | { readonly kind: 'failed'; readonly message: string }

// Return failures because callers void this load.
export async function readBranchCompareOutcome(
  client: UnvalidatedRpcRequestPort,
  worktreeId: string
): Promise<BranchCompareOutcome> {
  try {
    const bases = await resolveMobileBranchBaseRefs(baseRefReads(client, worktreeId))
    return await readBranchCompareForBases(client, worktreeId, bases)
  } catch (err) {
    return failedCompare(err)
  }
}

export async function readBranchCompareForBases(
  client: UnvalidatedRpcRequestPort,
  worktreeId: string,
  { compareBaseRef, missingReviewBaseFallback }: MobileBranchCompareBases
): Promise<BranchCompareOutcome> {
  const outcome = await readCompare(client, worktreeId, compareBaseRef)
  return missingReviewBaseFallback &&
    outcome.kind === 'ready' &&
    outcome.result.summary.status === 'invalid-base'
    ? readCompare(client, worktreeId, missingReviewBaseFallback)
    : outcome
}

async function readCompare(
  client: UnvalidatedRpcRequestPort,
  worktreeId: string,
  baseRef: string | null
): Promise<BranchCompareOutcome> {
  if (!baseRef) {
    return {
      kind: 'failed',
      message: translate(
        'sourceControl.branchCompareOutcome.baseBranchUnavailable',
        'Unable to resolve the base branch for comparison.'
      )
    }
  }
  try {
    const reply = await gitBranchCompareRead.request(client, {
      worktree: `id:${worktreeId}`,
      baseRef
    })
    // Inspect raw refusal to degrade on missing git capability.
    if (isMobileGitUnavailableReply(reply)) {
      return { kind: 'unavailable' }
    }
    try {
      return { kind: 'ready', result: gitBranchCompareRead.interpret(reply) }
    } catch (error) {
      return {
        kind: 'failed',
        message: refusedRpcMessageOrFallback(
          error,
          translate(
            'sourceControl.branchCompareOutcome.loadFailed',
            'Unable to load committed changes'
          )
        )
      }
    }
  } catch (err) {
    return failedCompare(err)
  }
}

function failedCompare(err: unknown): BranchCompareOutcome {
  return { kind: 'failed', message: branchCompareFailureMessage(err) }
}

export function branchCompareFailureMessage(err: unknown): string {
  return err instanceof Error
    ? err.message
    : translate('sourceControl.branchCompareOutcome.loadFailed', 'Unable to load committed changes')
}
