import { toast } from 'sonner'
import { BACKEND_OUTCOME_UNKNOWN_CODE } from '#shared/backend/backend-document-ipc'
import { outcomeUnknownText } from '@/runtime/errors/ipc-error'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'

export type HostedReviewWriteFailure = {
  kind: 'permission' | 'network' | 'unconfirmed' | 'other'
  /** One short line the person can act on; null when the provider gave nothing better. */
  cause: string | null
  /** The provider's own text, kept for the Details disclosure. */
  details: string | null
}

// Anchored: a bare "403" can be a PR number, and a 403 rate limit is worth retrying.
const PERMISSION =
  /not accessible by|\bforbidden\b|insufficient[ _](?:scope|permission)|must have (?:push|admin|write|maintain)|does not have (?:the )?(?:right )?permission|\bHTTP 403\b/i
const RATE_LIMIT = /rate limit/i
const NETWORK =
  /ECONN(?:REFUSED|RESET)|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|timed? ?out|network|unreachable|could not resolve host|socket hang up/i

/** One mapping for every review write (status, labels, reviewers): plain copy, raw text kept apart. */
export function classifyHostedReviewWriteFailure(
  failure: { message: string | null; errorCode?: string },
  copy: { reviewLabel: string; hostName: string }
): HostedReviewWriteFailure {
  const raw = failure.message?.trim() || null
  const code = failure.errorCode ?? ''
  if (code === BACKEND_OUTCOME_UNKNOWN_CODE) {
    return { kind: 'unconfirmed', cause: outcomeUnknownText(), details: null }
  }
  // A coded failure's text is Orca's own sentence, not the provider's, so it is never the Details.
  const details = code ? null : raw
  if (
    code.endsWith('PermissionDenied') ||
    (!code && raw && PERMISSION.test(raw) && !RATE_LIMIT.test(raw))
  ) {
    return {
      kind: 'permission',
      cause: translate(
        'pullRequestSidebar.writePermissionDenied',
        "You don't have permission to change this {{review}}.",
        { review: copy.reviewLabel }
      ),
      details
    }
  }
  if (code === 'networkError' || (!code && raw && NETWORK.test(raw))) {
    return {
      kind: 'network',
      cause: translate('pullRequestSidebar.writeUnreachable', "Can't reach {{host}}.", {
        host: copy.hostName
      }),
      details
    }
  }
  // Anything else keeps its own sentence on screen, as before.
  return { kind: 'other', cause: raw, details: null }
}

function FailureDescription({ failure }: { failure: HostedReviewWriteFailure }) {
  const t = useTranslate()
  return (
    <div className="flex flex-col gap-1">
      {failure.cause && <span>{failure.cause}</span>}
      {failure.details && failure.details !== failure.cause && (
        <details className="text-muted-foreground">
          <summary className="cursor-pointer">
            {t('pullRequestSidebar.writeFailureDetails', 'Details')}
          </summary>
          <div className="break-words">{failure.details}</div>
        </details>
      )}
    </div>
  )
}

/** No Retry for a refused permission, which can't succeed, or for a change that may have been made. */
export function toastHostedReviewWriteFailure(
  title: string,
  failure: HostedReviewWriteFailure,
  retry: (() => void) | null
): void {
  if (failure.kind === 'unconfirmed') {
    toast.error(outcomeUnknownText())
    return
  }
  toast.error(title, {
    description:
      failure.cause || failure.details ? <FailureDescription failure={failure} /> : undefined,
    action:
      failure.kind !== 'permission' && retry
        ? { label: translate('pullRequestSidebar.retry', 'Retry'), onClick: retry }
        : undefined
  })
}
