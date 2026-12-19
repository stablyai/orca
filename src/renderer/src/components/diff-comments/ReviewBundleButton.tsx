import { ChevronDown, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ButtonGroup } from '@/components/ui/button-group'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useTranslate } from '@/i18n/use-translate'
import { sendReviewBundle } from './diff-comment-factory-target'
import { useReviewBundleStore } from './review-bundle-store'

export function ReviewBundleButton({
  worktreeId
}: {
  worktreeId: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const bundle = useReviewBundleStore((state) => state.bundles[worktreeId])
  const sending = useReviewBundleStore((state) => state.sending[worktreeId] ?? false)
  const remove = useReviewBundleStore((state) => state.remove)
  if (!bundle) {
    return null
  }
  return (
    <ButtonGroup className="shrink-0" data-review-bundle="">
      <Button
        type="button"
        size="send-notes-sm"
        disabled={sending}
        onClick={() => void sendReviewBundle(worktreeId)}
      >
        {t('auto.components.diff.comments.ReviewBundle.send', 'Send Review Bundle ({{value0}})', {
          value0: bundle.comments.length
        })}
      </Button>
      <Popover>
        <PopoverTrigger asChild>
          <Button
            type="button"
            size="icon-xs"
            aria-label={t(
              'auto.components.diff.comments.ReviewBundle.show',
              'Show queued comments'
            )}
          >
            <ChevronDown />
          </Button>
        </PopoverTrigger>
        <PopoverContent align="end" className="w-80">
          <div className="pb-1 text-xs text-muted-foreground">
            {t('auto.components.diff.comments.ReviewBundle.recipient', 'To {{value0}}', {
              value0: bundle.to
            })}
          </div>
          <ul className="scrollbar-sleek max-h-64 overflow-y-auto">
            {bundle.comments.map((comment) => (
              <li key={comment.id} className="flex items-start gap-2 py-1">
                <div className="min-w-0 flex-1 text-xs">
                  <div className="truncate font-medium" title={comment.filePath}>
                    {comment.filePath}:
                    {comment.startLine === comment.endLine
                      ? comment.endLine
                      : `${comment.startLine}-${comment.endLine}`}
                  </div>
                  <div className="truncate text-muted-foreground">{comment.instruction}</div>
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  disabled={sending}
                  aria-label={t(
                    'auto.components.diff.comments.ReviewBundle.remove',
                    'Remove from review'
                  )}
                  onClick={() => remove(worktreeId, [comment.id])}
                >
                  <Trash2 />
                </Button>
              </li>
            ))}
          </ul>
        </PopoverContent>
      </Popover>
    </ButtonGroup>
  )
}
