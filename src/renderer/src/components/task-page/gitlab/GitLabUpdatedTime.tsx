import { RelativeTimeLabel } from '@/components/relative-time-label'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useIntlLocale } from '@/i18n/use-translate'
import { uiDateTimeFormat } from '@/i18n/ui-intl-formatters'

const EXACT_TIME: Intl.DateTimeFormatOptions = { dateStyle: 'medium', timeStyle: 'long' }

export function GitLabUpdatedTime({ at }: { at: string | null | undefined }): React.JSX.Element {
  const locale = useIntlLocale()
  const timestamp = at ? Date.parse(at) : Number.NaN
  if (!at || !Number.isFinite(timestamp)) {
    return <span className="text-xs text-muted-foreground" />
  }

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="min-w-0 truncate text-xs text-muted-foreground">
          <RelativeTimeLabel at={at} />
        </span>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={6}>
        {uiDateTimeFormat(EXACT_TIME, locale).format(timestamp)}
      </TooltipContent>
    </Tooltip>
  )
}
