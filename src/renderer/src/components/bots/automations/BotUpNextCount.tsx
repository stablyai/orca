import { Lightbulb } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'

/** A bot's new Up next suggestions, a sign and not a button: opening the bot is the row's click. */
export function BotUpNextCount({ count }: { count: number }): React.JSX.Element {
  const t = useTranslate()
  return (
    <span
      role="img"
      className="flex shrink-0 items-center gap-0.5 text-xs text-muted-foreground tabular-nums"
      aria-label={t('bots.palette.upNext', '{{count}} new suggestions', {
        count,
        defaultValue_one: '{{count}} new suggestion'
      })}
    >
      <Lightbulb className="size-3" aria-hidden="true" />
      {count}
    </span>
  )
}
