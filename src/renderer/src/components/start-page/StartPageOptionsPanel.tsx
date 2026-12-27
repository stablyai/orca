import type { ReactNode } from 'react'
import { ChevronLeft } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'

/** A new workspace's other choices, in place of the list they were opened from. */
export function StartPageOptionsPanel({
  onBack,
  children
}: {
  onBack: () => void
  children: ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div
      data-start-page-options=""
      role="group"
      aria-label={t('startPage.newWorkspaceOptions', 'New workspace options')}
      // Less the popover's border, or the header would scroll out by as much.
      className="flex max-h-[calc(var(--radix-popover-content-available-height)-2px)] flex-col"
    >
      <Button
        type="button"
        variant="ghost-inset"
        // The chevron and the name stand where the list has its icons and names.
        className="h-9 w-full shrink-0 justify-start gap-2.5 rounded-none border-b border-border px-3.5 text-[13px] font-normal has-[>svg]:px-3.5"
        onClick={onBack}
      >
        <ChevronLeft
          aria-label={t('common.back', 'Back')}
          className="size-3.5 text-muted-foreground"
        />
        {t('startPage.newWorkspace', 'New workspace')}
      </Button>
      <div className="@container scrollbar-sleek min-h-0 flex-1 overflow-y-auto px-3.5 py-1">
        {children}
      </div>
    </div>
  )
}
