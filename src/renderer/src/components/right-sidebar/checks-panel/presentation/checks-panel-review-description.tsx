import {
  gitCodeReviewLabel,
  gitCodeAccessLabel
} from '@/components/integrations/source-control/gitcode-access-label'
import { useTranslate } from '@/i18n/use-translate'
import type { ChecksPanelEmptyContentModel } from './empty-content-props'

export function ChecksPanelReviewDescription({
  emptyStateCopy,
  hostedReviewCreation,
  detail,
  retryText
}: {
  emptyStateCopy: { title: string; description: string }
  hostedReviewCreation: ChecksPanelEmptyContentModel['hostedReviewCreation']
  detail?: string | null
  retryText?: string | null
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      <div className="text-sm font-medium text-foreground">{emptyStateCopy.title}</div>
      <div className="mt-1 text-xs text-muted-foreground">
        {hostedReviewCreation?.gitCodeAccessFailure
          ? gitCodeAccessLabel(hostedReviewCreation.gitCodeAccessFailure, t)
          : emptyStateCopy.description}
      </div>
      {hostedReviewCreation?.provider === 'gitcode' && hostedReviewCreation.review?.checks && (
        <p className="mt-1 text-xs text-muted-foreground">
          {gitCodeReviewLabel(hostedReviewCreation.review.checks, t)}
        </p>
      )}
      {detail ? <div className="mt-1 text-xs text-muted-foreground">{detail}</div> : null}
      {retryText ? <div className="mt-1 text-xs text-muted-foreground">{retryText}</div> : null}
    </>
  )
}
