import type { MouseEvent, ReactNode } from 'react'
import { Check, Undo2 } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { ROW_CONTROL_CLASS_NAME, RowHoverControls, rowControlGuards } from './RowHoverControls'

/** One of a row's hover buttons, for an action that takes the row away. */
export function RowActionButton({
  label,
  disabledReason,
  onAct,
  children
}: {
  label: string
  disabledReason?: string
  onAct: () => void
  children: ReactNode
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          // Its own tooltip shows in place of the row's hover card.
          data-activity-thread-control=""
          aria-label={label}
          aria-disabled={!!disabledReason || undefined}
          className={cn(ROW_CONTROL_CLASS_NAME, disabledReason && 'cursor-not-allowed opacity-50')}
          {...rowControlGuards}
          onClick={(event: MouseEvent) => {
            event.stopPropagation()
            // A second click could hit the next row after this one moves.
            if (!disabledReason && event.detail <= 1) {
              onAct()
            }
          }}
        >
          {children}
        </button>
      </TooltipTrigger>
      {/* Beside the list, so it never covers the row above. */}
      <TooltipContent variant="surface" side="right" sideOffset={8} showArrow={false}>
        {disabledReason ?? label}
      </TooltipContent>
    </Tooltip>
  )
}

export function DoneButton({
  onArchive,
  archived = false,
  running = false
}: {
  onArchive: () => void
  archived?: boolean
  running?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const Icon = archived ? Undo2 : Check
  return (
    <RowActionButton
      label={
        archived
          ? t('threads.markNotDone', 'Mark as not done')
          : t('threads.markDone', 'Mark as done')
      }
      disabledReason={
        running
          ? t('threads.archiveRunning', 'This thread is running. Stop it or answer it first.')
          : undefined
      }
      onAct={onArchive}
    >
      <Icon className="size-3.5" />
    </RowActionButton>
  )
}

/** A compact row's one button. */
export function RowDoneButton({
  onArchive,
  archived,
  running,
  hoverOnly,
  time
}: {
  onArchive: () => void
  archived?: boolean
  running?: boolean
  hoverOnly?: boolean
  time?: ReactNode
}): React.JSX.Element {
  return (
    <RowHoverControls time={time} hoverOnly={hoverOnly}>
      <DoneButton onArchive={onArchive} archived={archived} running={running} />
    </RowHoverControls>
  )
}
