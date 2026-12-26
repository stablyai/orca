import React from 'react'
import { ChevronDown, ChevronUp } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { CalendarDetailStage } from './calendar-two-stage-state'

type CalendarDetailHandleBarProps = {
  detailStage: CalendarDetailStage
  onExpandDetail: () => void
  onCollapseDetail: () => void
}

export function CalendarDetailHandleBar({
  detailStage,
  onExpandDetail,
  onCollapseDetail
}: CalendarDetailHandleBarProps): React.JSX.Element {
  const t = useTranslate()
  const collapsed = detailStage === 'collapsed'

  const expandToTopLabel = t('railCalendar.detail.expandToTop', 'Expand to top')
  const collapseToBottomLabel = t('railCalendar.detail.collapseToBottom', 'Collapse to bottom')
  const restoreDefaultLabel = t('railCalendar.detail.restoreDefault', 'Restore default view')
  const showDetailsLabel = t('railCalendar.detail.showDetails', 'Show item details')

  return (
    <div
      data-testid="calendar-detail-handle-bar"
      className={cn(
        'flex h-4.5 shrink-0 justify-center bg-cal-canvas',
        collapsed ? 'items-end' : 'items-start'
      )}
    >
      {detailStage === 'default' ? (
        <div className="inline-flex h-4 items-center overflow-hidden rounded-b-md border border-t-0 border-cal-border bg-cal-handle-bg">
          <button
            type="button"
            data-testid="calendar-detail-expand-handle"
            aria-label={expandToTopLabel}
            title={expandToTopLabel}
            onClick={onExpandDetail}
            className="inline-flex h-full w-7 cursor-pointer items-center justify-center text-cal-text-sub transition-colors hover:bg-cal-handle-hover hover:text-cal-handle-fg focus-visible:ring-2 focus-visible:ring-cal-selected-ring focus-visible:outline-none focus-visible:ring-inset"
          >
            <ChevronUp className="size-3" />
          </button>
          <span className="h-2.5 w-px shrink-0 bg-cal-border" aria-hidden />
          <button
            type="button"
            data-testid="calendar-detail-collapse-handle"
            aria-label={collapseToBottomLabel}
            title={collapseToBottomLabel}
            onClick={onCollapseDetail}
            className="inline-flex h-full w-7 cursor-pointer items-center justify-center text-cal-text-sub transition-colors hover:bg-cal-handle-hover hover:text-cal-handle-fg focus-visible:ring-2 focus-visible:ring-cal-selected-ring focus-visible:outline-none focus-visible:ring-inset"
          >
            <ChevronDown className="size-3" />
          </button>
        </div>
      ) : detailStage === 'expanded' ? (
        <button
          type="button"
          data-testid="calendar-detail-collapse-handle"
          aria-label={restoreDefaultLabel}
          title={restoreDefaultLabel}
          onClick={onCollapseDetail}
          className="inline-flex h-4 w-11 cursor-pointer items-center justify-center rounded-b-md border border-t-0 border-cal-border bg-cal-handle-bg text-cal-text-sub transition-all duration-150 hover:w-14 hover:bg-cal-handle-hover hover:text-cal-handle-fg focus-visible:ring-2 focus-visible:ring-cal-selected-ring focus-visible:outline-none"
        >
          <ChevronDown className="size-3" />
        </button>
      ) : (
        <button
          type="button"
          data-testid="calendar-detail-expand-handle"
          aria-label={showDetailsLabel}
          title={showDetailsLabel}
          onClick={onExpandDetail}
          className="inline-flex h-4 w-11 cursor-pointer items-center justify-center rounded-t-md border border-b-0 border-cal-border bg-cal-handle-bg text-cal-text-sub transition-all duration-150 hover:w-14 hover:bg-cal-handle-hover hover:text-cal-handle-fg focus-visible:ring-2 focus-visible:ring-cal-selected-ring focus-visible:outline-none"
        >
          <ChevronUp className="size-3" />
        </button>
      )}
    </div>
  )
}
