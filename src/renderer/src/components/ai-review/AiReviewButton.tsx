import { Sparkles } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useTranslate } from '@/i18n/use-translate'
import { AiReviewPopoverBody } from './AiReviewPopoverBody'
import { useAiReview } from './use-ai-review'

/** Starts AI review passes on a workspace's changes and shows each reviewer's progress. */
export function AiReviewButton({
  worktreeId,
  branchBaseRef,
  preferBranch = false,
  className
}: {
  worktreeId: string | null
  branchBaseRef: string | null
  preferBranch?: boolean
  className?: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const review = useAiReview(worktreeId)
  if (!worktreeId || !review.target) {
    return null
  }
  const running = review.run?.state === 'running'
  const label = running
    ? t('aiReview.button.running', 'Reviewing…')
    : t('aiReview.button.idle', 'Review with AI')
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost-muted"
          size="xs"
          className={className}
          aria-label={label}
          data-testid="ai-review-button"
        >
          {running ? <LoadingSpinner className="size-3" /> : <Sparkles />}
          {label}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72" data-testid="ai-review-popover">
        <AiReviewPopoverBody
          review={review}
          branchBaseRef={branchBaseRef}
          preferBranch={preferBranch}
        />
      </PopoverContent>
    </Popover>
  )
}
