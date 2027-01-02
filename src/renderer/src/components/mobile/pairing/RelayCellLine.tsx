import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'

// Show the landed Relay cell for support; the scheme offers no actionable detail.
export function relayCellLabel(cellUrl: string | undefined): string | null {
  try {
    return (cellUrl && new URL(cellUrl).host) || null
  } catch {
    return null
  }
}

export function RelayCellLine({
  cell,
  className
}: {
  cell: string
  className?: string
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <p className={cn('text-xs text-muted-foreground', className)} data-testid="relay-cell-line">
      {t('auto.components.settings.MobilePairingConnectionOptions.relayCell', 'Relay cell')}
      {`: ${cell}`}
    </p>
  )
}
