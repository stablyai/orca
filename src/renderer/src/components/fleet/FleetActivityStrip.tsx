import { useTranslate } from '@/i18n/use-translate'

/** Busy minutes per hour over the last day, oldest left; parallel work fills a bar sooner. */
export function FleetActivityStrip({ hourly }: { hourly: number[] }): React.JSX.Element {
  const t = useTranslate()
  const peak = Math.max(60, ...hourly)
  return (
    <div
      role="img"
      aria-label={t('fleet.history.strip', 'Busy time per hour over the last 24 hours')}
      className="flex h-4 w-full max-w-72 items-end gap-px"
      data-fleet-activity
    >
      {hourly.map((minutes, index) => (
        <span
          key={index}
          className="flex h-full flex-1 items-end rounded-[1px] bg-muted"
          title={t('fleet.history.stripHour', 'busy minutes: {{n}}', { n: minutes })}
        >
          <span
            className="w-full rounded-[1px] bg-primary/70"
            style={{ height: minutes > 0 ? `${Math.max(12, (minutes / peak) * 100)}%` : 0 }}
          />
        </span>
      ))}
    </div>
  )
}
