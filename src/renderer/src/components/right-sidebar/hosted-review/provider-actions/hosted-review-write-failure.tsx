import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'

export type HostedReviewWriteFailure = {
  kind: 'permission' | 'network' | 'other'
  /** One short line the person can act on; null when the provider gave nothing better. */
  cause: string | null
  /** The provider's own text, kept for the Details disclosure. */
  details: string | null
}

const PERMISSION =
  /\b403\b|not accessible|forbidden|insufficient (?:scope|permission)|must have (?:push|admin|write|maintain)|permission/i
const NETWORK =
  /ECONN(?:REFUSED|RESET)|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|timed? ?out|network|unreachable|could not resolve host|socket hang up/i

/** One mapping for every review write (status, labels, reviewers): plain copy, raw text kept apart. */
export function classifyHostedReviewWriteFailure(
  failure: { message: string | null; errorCode?: string },
  copy: { reviewLabel: string; hostName: string }
): HostedReviewWriteFailure {
  const raw = failure.message?.trim() || null
  const code = failure.errorCode ?? ''
  if (code.endsWith('PermissionDenied') || (raw && PERMISSION.test(raw))) {
    return {
      kind: 'permission',
      cause: translate(
        'pullRequestSidebar.writePermissionDenied',
        "You don't have permission to change this {{review}}.",
        { review: copy.reviewLabel }
      ),
      details: raw
    }
  }
  if (code === 'networkError' || (raw && NETWORK.test(raw))) {
    return {
      kind: 'network',
      cause: translate('pullRequestSidebar.writeUnreachable', "Can't reach {{host}}.", {
        host: copy.hostName
      }),
      details: raw
    }
  }
  return { kind: 'other', cause: null, details: raw }
}

function FailureDescription({ failure }: { failure: HostedReviewWriteFailure }) {
  const t = useTranslate()
  return (
    <span className="flex flex-col gap-1">
      {failure.cause && <span>{failure.cause}</span>}
      {failure.details && failure.details !== failure.cause && (
        <details className="text-muted-foreground">
          <summary className="cursor-pointer">
            {t('pullRequestSidebar.writeFailureDetails', 'Details')}
          </summary>
          <span className="break-words">{failure.details}</span>
        </details>
      )}
    </span>
  )
}

/** A refused permission offers no Retry: trying again can't succeed until access changes. */
export function toastHostedReviewWriteFailure(
  title: string,
  failure: HostedReviewWriteFailure,
  retry: (() => void) | null
): void {
  toast.error(title, {
    description:
      failure.cause || failure.details ? <FailureDescription failure={failure} /> : undefined,
    action:
      failure.kind !== 'permission' && retry
        ? { label: translate('pullRequestSidebar.retry', 'Retry'), onClick: retry }
        : undefined
  })
}
