import { useTranslate } from '@/i18n/use-translate'

/** A provider card's refresh-failure label and message; tooltips invert the theme via `inverted`. */
export function ProviderUsageErrorMessage({
  message,
  label,
  detail,
  stale = false,
  inverted = false
}: {
  message: string
  label?: string
  /** Raw provider error, kept as a hover detail when the message replaces it. */
  detail?: string
  /** When true, prior data is still visible — show a softer "refresh failed" label. */
  stale?: boolean
  inverted?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const labelClass = inverted ? 'text-background/80' : 'text-foreground/85'
  const detailClass = inverted ? 'text-background/55' : 'text-muted-foreground'
  const genericRefreshLabel = t('auto.components.status.bar.tooltip.e740f92596', 'Refresh failed')
  const staleRefreshLabel = t(
    'auto.components.status.bar.tooltip.a9a318b7a3',
    'Refresh failed — showing cached data'
  )
  const resolvedLabel =
    stale && (!label || label === genericRefreshLabel)
      ? staleRefreshLabel
      : (label ?? genericRefreshLabel)

  return (
    <div className="space-y-0.5" title={detail}>
      <div className={`text-[11px] font-medium ${labelClass}`}>{resolvedLabel}</div>
      {message !== resolvedLabel && message !== genericRefreshLabel ? (
        <div className={detailClass}>{message}</div>
      ) : null}
    </div>
  )
}
