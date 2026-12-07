import { Bookmark } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { HOVER_ACTION_GROUP_CLASS } from './session-row-hover-actions'

/** Revealed on hover like the actions beside it; the metadata line marks bookmarked rows at rest. */
export function SessionBookmarkToggle({
  bookmarked,
  onToggle
}: {
  bookmarked: boolean
  onToggle: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const label = bookmarked
    ? t('aiVault.bookmarks.remove', 'Remove Bookmark')
    : t('aiVault.bookmarks.add', 'Add Bookmark')
  return (
    <div className={HOVER_ACTION_GROUP_CLASS}>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={label}
            aria-pressed={bookmarked}
            draggable={false}
            onClick={(event) => {
              event.stopPropagation()
              onToggle()
            }}
            data-testid="ai-vault-session-bookmark"
            className="can-hover:pointer-events-none group-hover/session-row:pointer-events-auto group-focus-within/session-row:pointer-events-auto focus-visible:pointer-events-auto"
          >
            <Bookmark className={cn('size-3.5', bookmarked && 'fill-current')} />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={4}>
          {label}
        </TooltipContent>
      </Tooltip>
    </div>
  )
}
