import type { MouseEvent, ReactNode } from 'react'
import { Check, Undo2 } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { ROW_CONTROL_CLASS_NAME, RowHoverControls, rowControlGuards } from './RowHoverControls'

/** One of a row's hover buttons, for an action that takes the row away. */
export function RowActionButton({
  label,
  onAct,
  children
}: {
  label: string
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
          className={ROW_CONTROL_CLASS_NAME}
          {...rowControlGuards}
          onClick={(event: MouseEvent) => {
            event.stopPropagation()
            // A second click could hit the next row after this one moves.
            if (event.detail <= 1) {
              onAct()
            }
          }}
        >
          {children}
        </button>
      </TooltipTrigger>
      {/* Beside the list, so it never covers the row above. */}
      <TooltipContent variant="surface" side="right" sideOffset={8} showArrow={false}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}

export function DoneButton({
  onArchive,
  archived = false
}: {
  onArchive: () => void
  archived?: boolean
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
      onAct={onArchive}
    >
      <Icon className="size-3.5" />
    </RowActionButton>
  )
}

/** A compact row's one button. */
export function RowDoneButton({
  onArchive,
  time
}: {
  onArchive: () => void
  time?: ReactNode
}): React.JSX.Element {
  return (
    <RowHoverControls time={time}>
      <DoneButton onArchive={onArchive} />
    </RowHoverControls>
  )
}
