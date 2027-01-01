import { Button } from '@/components/ui/button'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { SCROLL_WINDOW_ROWS } from './useCsvRowWindow'

export function CsvRowWindowControls({
  rowCount,
  windowStart,
  onMove
}: {
  rowCount: number
  windowStart: number
  onMove: (windowStart: number) => void
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  return (
    <div className="flex items-center gap-2 border-t border-border px-3 py-1 text-xs text-muted-foreground">
      <Button
        variant="ghost"
        size="xs"
        disabled={windowStart === 0}
        onClick={() => onMove(Math.max(0, windowStart - SCROLL_WINDOW_ROWS))}
      >
        {t('csv.previousRows', 'Previous rows')}
      </Button>
      <span>
        {t('csv.rowWindow', 'Rows {{first}}–{{last}}', {
          first: (windowStart + 1).toLocaleString(intlLocale),
          last: Math.min(rowCount, windowStart + SCROLL_WINDOW_ROWS).toLocaleString(intlLocale)
        })}
      </span>
      <Button
        variant="ghost"
        size="xs"
        disabled={windowStart + SCROLL_WINDOW_ROWS >= rowCount}
        onClick={() => onMove(windowStart + SCROLL_WINDOW_ROWS)}
      >
        {t('csv.nextRows', 'Next rows')}
      </Button>
    </div>
  )
}
