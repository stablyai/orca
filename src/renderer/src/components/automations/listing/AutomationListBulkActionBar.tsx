import React from 'react'
import { Pause, Play, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/class-names'
import { RAIL_PAGE_GUTTER_X } from '@/components/rail-page/RailPage'
import { useTranslate } from '@/i18n/use-translate'
import type { BulkAutomationSelectionSummary } from './automation-bulk-selection'
import type { AutomationListRow } from './automation-list-row-identity'

export function AutomationListBulkActionBar({
  selectedCount,
  summary,
  isPending,
  onClear,
  onSetEnabled,
  onDelete
}: {
  selectedCount: number
  summary: BulkAutomationSelectionSummary
  isPending: boolean
  onClear: () => void
  onSetEnabled: (rows: readonly AutomationListRow[], enabled: boolean) => void
  onDelete: (rows: readonly AutomationListRow[]) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div
      role="region"
      aria-label={t('automations.bulk.selectionBarLabel', 'Selected automations')}
      data-automation-bulk-selection=""
      className={cn(
        'flex min-h-11 shrink-0 flex-wrap items-center gap-2 border-t border-border bg-background py-2',
        RAIL_PAGE_GUTTER_X
      )}
    >
      <span className="text-xs font-medium tabular-nums text-foreground">
        {t('automations.bulk.selectedCount', '{{count}} selected', { count: selectedCount })}
      </span>
      <div className="ml-auto flex flex-wrap items-center gap-1.5">
        <Button type="button" variant="ghost" size="xs" disabled={isPending} onClick={onClear}>
          {t('automations.bulk.clearSelection', 'Clear')}
        </Button>
        {summary.pausableRows.length > 0 ? (
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={isPending}
            onClick={() => onSetEnabled(summary.pausableRows, false)}
          >
            <Pause className="size-3.5" />
            {summary.pausableRows.length === selectedCount
              ? t('auto.components.automations.AutomationsPage.b457436d6a', 'Pause')
              : t('automations.bulk.pauseButtonCount', 'Pause {{count}}', {
                  count: summary.pausableRows.length
                })}
          </Button>
        ) : null}
        {summary.resumableRows.length > 0 ? (
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={isPending}
            onClick={() => onSetEnabled(summary.resumableRows, true)}
          >
            <Play className="size-3.5" />
            {summary.resumableRows.length === selectedCount
              ? t('auto.components.automations.AutomationsPage.376631ef2b', 'Resume')
              : t('automations.bulk.resumeButtonCount', 'Resume {{count}}', {
                  count: summary.resumableRows.length
                })}
          </Button>
        ) : null}
        <Button
          type="button"
          variant="destructive"
          size="xs"
          disabled={summary.deletableRows.length === 0 || isPending}
          onClick={() => onDelete(summary.deletableRows)}
        >
          <Trash2 className="size-3.5" />
          {summary.deletableRows.length > 0 && summary.deletableRows.length < selectedCount
            ? t('automations.bulk.deleteButtonCount', 'Delete {{count}}', {
                count: summary.deletableRows.length
              })
            : t('auto.components.automations.AutomationsPage.15e0bfb13b', 'Delete')}
        </Button>
      </div>
    </div>
  )
}
