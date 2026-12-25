import { Play } from 'lucide-react'
import { useTransition } from 'react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { errorMessage } from '../../../../../shared/errors/error-message'

/** Resuming removes the focused item, so arrow keys need its row, or the menu when the row is disabled. */
function returnFocusOnRemoval(item: HTMLDivElement): () => void {
  return () => {
    if (item === document.activeElement) {
      const row = item.parentElement?.querySelector<HTMLElement>(
        '[data-variant=account-row]:not([data-disabled])'
      )
      const target = row ?? item.closest<HTMLElement>('[role=menu]')
      target?.focus({ preventScroll: true })
    }
  }
}

/** Covers a row's paused badge. A sibling menu item, so it never selects the row and works while the row is disabled. */
export function ResumeAccountItem({
  accountLabel,
  onResume
}: {
  accountLabel: string
  onResume: () => Promise<void>
}): React.JSX.Element {
  const t = useTranslate()
  const [saving, startSaving] = useTransition()
  const resumeText = t('accounts.pause.resume', 'Resume account for auto switching')
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <DropdownMenuItem
          ref={returnFocusOnRemoval}
          variant="account-row-action"
          aria-label={`${resumeText}: ${accountLabel}`}
          aria-busy={saving || undefined}
          className="group/resume absolute top-[anchor(center)] left-[anchor(center)] size-6 -translate-1/2 justify-center [position-anchor:--paused-account]"
          onSelect={(event) => {
            event.preventDefault()
            if (saving) {
              return
            }
            startSaving(async () => {
              try {
                await onResume()
              } catch (error) {
                toast.error(
                  t(
                    'accounts.automaticSwitch.saveFailed',
                    'Could not save automatic account switching'
                  ),
                  { description: errorMessage(error) }
                )
              }
            })
          }}
        >
          <span
            className={cn('flex shrink-0', !saving && 'opacity-0 group-focus/resume:opacity-100')}
          >
            <Badge variant="accountIconAction">
              {saving ? (
                <LoadingSpinner className="size-2.5" />
              ) : (
                <Play aria-hidden="true" className="size-2.5 fill-current" />
              )}
            </Badge>
          </span>
        </DropdownMenuItem>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={6}>
        {resumeText}
      </TooltipContent>
    </Tooltip>
  )
}
