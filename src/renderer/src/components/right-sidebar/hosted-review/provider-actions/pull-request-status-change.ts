import {
  BACKEND_OUTCOME_UNKNOWN_CODE,
  isBackendOutcomeUnknown
} from '#shared/backend/backend-document-ipc'
import type { HostedReviewState } from '#shared/source-control/hosted-review/hosted-review-contracts'
import type { HostedReviewPropertiesResult } from '#shared/rpc-contract/source-control/hosted-review-params'

export type PullRequestStatusTarget = 'open' | 'draft' | 'closed'
export type PullRequestStatusAccess =
  | Pick<HostedReviewPropertiesResult, 'canClose' | 'canReopen' | 'canChangeDraft'>
  // Older servers can't report access or mark drafts; their existing close, reopen and ready writes still work.
  | 'legacy'
export type PullRequestStatusMenuItem = 'draft' | 'ready' | 'close' | 'reopen'
type WriteResult = { ok: true } | { ok: false; error: string; errorCode?: string }

export function pullRequestStatusMenuItems(
  state: HostedReviewState,
  access: PullRequestStatusAccess | null
): PullRequestStatusMenuItem[] {
  if (!access || state === 'merged') {
    return []
  }
  const legacy = access === 'legacy'
  if (state === 'closed') {
    return legacy || access.canReopen ? ['reopen'] : []
  }
  const readiness: PullRequestStatusMenuItem[] =
    legacy && state === 'open' ? [] : legacy || access.canChangeDraft ? ['draft', 'ready'] : []
  return [...readiness, ...(legacy || access.canClose ? (['close'] as const) : [])]
}

/** Status choices for the PR header action menus: Ready is the draft primary button, not a menu row. */
export function pullRequestHeaderStatusItems(
  state: HostedReviewState,
  access: PullRequestStatusAccess | null
): PullRequestStatusMenuItem[] {
  return pullRequestStatusMenuItems(state, access).filter(
    (item) => item !== 'ready' && !(state === 'draft' && item === 'draft')
  )
}

export function pullRequestStatusMenuTarget(
  item: PullRequestStatusMenuItem
): PullRequestStatusTarget {
  return item === 'draft' ? 'draft' : item === 'close' ? 'closed' : 'open'
}

/** One status write, then the existing post-write read; a failed read is retried alone, never by replaying the write. */
export async function runPullRequestStatusChange(deps: {
  target: PullRequestStatusTarget
  write: () => Promise<WriteResult>
  refresh: () => Promise<boolean>
  setPending: (target: PullRequestStatusTarget | null) => void
  release?: () => void
  onWriteFailed: (failure: { message: string | null; errorCode?: string }) => void
  onReadFailed: () => void
}): Promise<'confirmed' | 'write-failed' | 'read-failed'> {
  deps.setPending(deps.target)
  let released = false
  const release = (): void => {
    if (!released) {
      released = true
      deps.release?.()
    }
  }
  try {
    const result = await deps.write().catch((error): WriteResult => ({
      ok: false,
      error: error instanceof Error ? error.message : '',
      ...(isBackendOutcomeUnknown(error) ? { errorCode: BACKEND_OUTCOME_UNKNOWN_CODE } : {})
    }))
    if (!result.ok) {
      deps.setPending(null)
      // The write may have landed before failing, so read confirmed state before releasing and offering Retry.
      await deps.refresh().catch(() => false)
      release()
      deps.onWriteFailed({ message: result.error || null, errorCode: result.errorCode })
      return 'write-failed'
    }
    const read = await deps.refresh().catch(() => false)
    deps.setPending(null)
    release()
    if (!read) {
      deps.onReadFailed()
      return 'read-failed'
    }
    return 'confirmed'
  } finally {
    release()
  }
}
