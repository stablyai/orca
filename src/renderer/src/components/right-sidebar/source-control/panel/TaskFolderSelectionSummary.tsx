import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'

/** File count for the next commit and, in the All tab (`included` set), how many repos it covers. */
export function TaskFolderSelectionSummary({
  stagedOnly,
  fileCount,
  included,
  total,
  disabled,
  onIncludeAll
}: {
  stagedOnly: boolean
  fileCount: number
  included: number | null
  total: number
  disabled: boolean
  onIncludeAll: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-2xs text-muted-foreground tabular-nums">
      <span>
        {stagedOnly
          ? t('sourceControl.multiRepo.stagedCount', '{{count}} staged only', {
              count: fileCount
            })
          : t('sourceControl.multiRepo.selectedCount', '{{count}} files selected', {
              count: fileCount,
              defaultValue_one: '1 file selected'
            })}
      </span>
      {included !== null && (
        <span className="flex items-center gap-1.5">
          {t(
            'sourceControl.multiRepo.includedSummary',
            '{{included}} of {{total}} repos included',
            { included, total }
          )}
          {included < total && (
            <Button
              variant="link"
              size="xs-tight"
              className="h-auto"
              disabled={disabled}
              onClick={onIncludeAll}
            >
              {t('sourceControl.multiRepo.includeAll', 'Include all')}
            </Button>
          )}
        </span>
      )}
    </div>
  )
}
