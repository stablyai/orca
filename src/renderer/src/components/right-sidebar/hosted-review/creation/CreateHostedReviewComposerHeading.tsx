import { ChevronDown, GitMerge, GitPullRequestArrow } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { CollapsibleTrigger } from '@/components/ui/collapsible'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import type { HostedReviewProvider } from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import { CreateHostedReviewComposerMessage } from './CreateHostedReviewComposerMessage'

/** The compact entry keeps in-flight work and failures visible when its form is folded. */
export function CreateHostedReviewComposerHeading({
  provider,
  reviewLabel,
  collapsed,
  onCollapsedChange,
  progress,
  generateError,
  createError,
  baseSearchError,
  children
}: {
  provider: HostedReviewProvider
  reviewLabel: string
  collapsed: boolean
  onCollapsedChange?: (collapsed: boolean) => void
  progress: string | null
  generateError: string | null
  createError: string | null
  baseSearchError: string | null
  children: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const showErrors = collapsed && Boolean(generateError || createError || baseSearchError)
  const ReviewIcon = provider === 'gitlab' ? GitMerge : GitPullRequestArrow
  const heading = (
    <>
      {!onCollapsedChange ? (
        <ReviewIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
      ) : null}
      <span className="truncate font-medium text-foreground">
        {t('auto.components.right.sidebar.SourceControl.e1970d327d', 'New {{value0}}', {
          value0: reviewLabel
        })}
      </span>
    </>
  )
  return (
    <>
      <div className="flex min-w-0 items-center justify-between gap-2">
        {onCollapsedChange ? (
          <CollapsibleTrigger asChild>
            <Button variant="disclosure" size="inlineText" className="min-w-0">
              <ChevronDown
                className={cn('size-3.5 shrink-0 text-muted-foreground', collapsed && '-rotate-90')}
                aria-hidden="true"
              />
              {heading}
            </Button>
          </CollapsibleTrigger>
        ) : (
          <div className="flex min-w-0 items-center gap-1.5 text-xs">{heading}</div>
        )}
        {children}
      </div>
      {collapsed && progress ? (
        <p role="status" className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <LoadingSpinner className="size-3 shrink-0" />
          {progress}
        </p>
      ) : null}
      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        className={showErrors ? 'space-y-1' : 'sr-only'}
      >
        {collapsed && generateError ? (
          <CreateHostedReviewComposerMessage>{generateError}</CreateHostedReviewComposerMessage>
        ) : null}
        {collapsed && createError ? (
          <CreateHostedReviewComposerMessage>{createError}</CreateHostedReviewComposerMessage>
        ) : null}
        {collapsed && baseSearchError ? (
          <CreateHostedReviewComposerMessage>{baseSearchError}</CreateHostedReviewComposerMessage>
        ) : null}
      </div>
    </>
  )
}
