import { Progress } from '@/components/ui/progress'

/** One "used of limit" line; with no limit it shows the figure alone, never an empty bar. */
export function FleetMeter({
  label,
  used,
  limit,
  text
}: {
  label: string
  used: number | null
  limit: number | null
  text: string
}): React.JSX.Element {
  const ratio = used !== null && limit !== null && limit > 0 ? Math.min(1, used / limit) : null
  return (
    <div className="grid grid-cols-[6.5rem_1fr] items-center gap-2 text-xs">
      <span className="truncate text-muted-foreground">{label}</span>
      <div className="flex min-w-0 items-center gap-2">
        {ratio !== null ? (
          <Progress
            value={Math.round(ratio * 100)}
            aria-label={label}
            className="h-1.5 w-24 shrink-0"
          />
        ) : null}
        <span className="min-w-0 truncate tabular-nums">{text}</span>
      </div>
    </div>
  )
}
