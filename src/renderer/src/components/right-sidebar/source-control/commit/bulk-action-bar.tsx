import { Plus, Minus, X, Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'

export function BulkActionBar({
  selectedCount,
  stageableCount,
  unstageableCount,
  onStage,
  onUnstage,
  onClear,
  isExecuting
}: {
  selectedCount: number
  stageableCount: number
  unstageableCount: number
  onStage: () => void
  onUnstage: () => void
  onClear: () => void
  isExecuting: boolean
}) {
  const t = useTranslate()
  return (
    <div
      className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-t border-border bg-background px-3 py-2"
      aria-busy={isExecuting}
    >
      <div className="flex min-w-0 grow items-center justify-between gap-2">
        <span className="min-w-0 text-xs font-medium tabular-nums [overflow-wrap:anywhere]">
          {t('auto.components.right.sidebar.BulkActionBar.selectedCount', '{{count}} selected', {
            count: selectedCount,
            defaultValue_one: '{{count}} selected'
          })}
        </span>
        {isExecuting ? (
          <span className="flex size-7 shrink-0 items-center justify-center">
            <Loader2 className="size-3.5 animate-spin text-muted-foreground" />
          </span>
        ) : (
          <Button
            type="button"
            variant="ghost-muted"
            size="icon-sm"
            className="size-7"
            onClick={onClear}
            aria-label={t(
              'auto.components.right.sidebar.BulkActionBar.clearSelection',
              'Clear selection'
            )}
          >
            <X className="size-3.5" />
          </Button>
        )}
      </div>
      <div className="flex min-w-0 grow flex-wrap gap-1.5">
        {stageableCount > 0 && (
          <Button
            type="button"
            variant="secondary"
            size="xs"
            className="h-auto min-h-7 min-w-0 flex-auto whitespace-normal [overflow-wrap:anywhere]"
            onClick={onStage}
            disabled={isExecuting}
          >
            <Plus className="size-3" />
            {t('auto.components.right.sidebar.BulkActionBar.stageCount', 'Stage ({{count}})', {
              count: stageableCount
            })}
          </Button>
        )}
        {unstageableCount > 0 && (
          <Button
            type="button"
            variant="secondary"
            size="xs"
            className="h-auto min-h-7 min-w-0 flex-auto whitespace-normal [overflow-wrap:anywhere]"
            onClick={onUnstage}
            disabled={isExecuting}
          >
            <Minus className="size-3" />
            {t('auto.components.right.sidebar.BulkActionBar.unstageCount', 'Unstage ({{count}})', {
              count: unstageableCount
            })}
          </Button>
        )}
      </div>
    </div>
  )
}
