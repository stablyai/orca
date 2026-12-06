import { useIntlLocale, useTranslate } from '@/i18n/use-translate'

export function QwenTokenPlanCreditsDetail({
  credits,
  inverted = false
}: {
  credits: { used: number; total: number }
  inverted?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const format = (value: number): string => Math.round(value).toLocaleString(intlLocale)
  return (
    <div className="flex items-baseline justify-between gap-2 text-xs">
      <span className={`font-semibold ${inverted ? 'text-background' : 'text-foreground'}`}>
        {t('auto.components.status.bar.qwenTokenPlan.creditsTitle', 'Credits')}
      </span>
      <span
        className={`shrink-0 tabular-nums ${inverted ? 'text-background/60' : 'text-muted-foreground'}`}
      >
        {t('auto.components.status.bar.qwenTokenPlan.creditsUsed', '{{used}} of {{total}} used', {
          used: format(credits.used),
          total: format(credits.total)
        })}
      </span>
    </div>
  )
}
