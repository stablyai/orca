import { Button } from '@/components/ui/button'
import { cn } from '@/lib/class-names'
import type { getNativeChatMessageTimeFormatter } from '#shared/native-chat/transcript/messages/native-chat-message-time'
import { effortLevel, tierDirection, type ModelSwitch } from './native-chat-switch-history'

export function switchTime(row: ModelSwitch) {
  const time = row.at === null ? null : new Date(row.at)
  return time && !Number.isNaN(time.getTime()) ? time : null
}

export function NativeChatSwitchChart({
  visible,
  selected,
  select,
  palette,
  levels,
  unknown,
  describe,
  clock,
  formatter
}: {
  visible: readonly ModelSwitch[]
  selected: ModelSwitch
  select: (id: string) => void
  palette: ReadonlyMap<string, string>
  levels: string[]
  unknown: string
  describe: (m: ModelSwitch['to']) => string
  clock: Intl.DateTimeFormat
  formatter: ReturnType<typeof getNativeChatMessageTimeFormatter>
}) {
  const effortMode = levels.length > 0
  const showUnknown = effortMode && visible.some((r) => !r.from.effort || !r.to.effort)
  return (
    <div className="mx-4 mb-3 flex" dir="ltr">
      {effortMode && (
        <div aria-hidden className="me-2 flex shrink-0 flex-col text-2xs text-muted-foreground">
          {levels
            .toReversed()
            .concat(showUnknown ? [unknown] : [])
            .map((level) => (
              <span className="flex h-5 items-center" key={level}>
                {level}
              </span>
            ))}
        </div>
      )}
      {visible.map((row, i) => {
        const prev = visible[i - 1]
        const next = visible[i + 1]
        const split = (a: ModelSwitch, b: ModelSwitch) =>
          b.gap ||
          a.to.id !== b.from.id ||
          (effortMode
            ? !a.to.effort || a.to.effort !== b.from.effort
            : !!tierDirection(a) !== !!tierDirection(b))
        const gapBefore = prev && split(prev, row)
        const gapAfter = next && split(row, next)
        const active = selected === row
        const at = switchTime(row)
        const chartHeight = effortMode ? (showUnknown ? 120 : 100) : 62
        const position = (m: ModelSwitch['to']) =>
          effortMode
            ? 90 - (effortLevel(m) ?? -1) * 20
            : tierDirection(row)
              ? 52 - (m.tier ?? 1.5) * 14
              : 31
        const start = position(row.from)
        const end = position(row.to)
        const missingEffort = effortMode && (!row.from.effort || !row.to.effort)
        const modelChange = row.from.id !== row.to.id
        const bend = Math.sign(end - start) * 4
        return (
          <Button
            key={row.id}
            size="inline"
            type="button"
            variant="ghost-inset"
            aria-pressed={active}
            aria-label={[at && formatter.formatDated(at), describe(row.from), '→', describe(row.to)]
              .filter(Boolean)
              .join(' ')}
            onClick={() => select(row.id)}
            className="h-auto min-w-0 flex-1"
          >
            <span
              className={cn(
                'relative flex w-full min-w-0 flex-col items-center rounded-md pb-1 text-2xs',
                active
                  ? 'bg-muted/80 font-medium text-foreground'
                  : 'font-normal text-muted-foreground'
              )}
            >
              <svg
                aria-hidden
                viewBox={`0 0 100 ${chartHeight}`}
                preserveAspectRatio="none"
                className="size-full"
                style={{ height: `${chartHeight / 16}rem` }}
              >
                {effortMode &&
                  levels.map((level, k) => (
                    <path
                      key={level}
                      d={`M 0 ${10 + 20 * k} H 100`}
                      className="text-border"
                      stroke="currentColor"
                      strokeDasharray="3 4"
                      vectorEffect="non-scaling-stroke"
                    />
                  ))}
                {modelChange && (
                  <path
                    d={`M 24 ${start} L 50 ${end}`}
                    className="text-muted-foreground"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeOpacity="0.8"
                    strokeDasharray="3 4"
                    strokeLinecap="round"
                    vectorEffect="non-scaling-stroke"
                  />
                )}
                <path
                  d={
                    missingEffort || modelChange
                      ? `M ${gapBefore ? 8 : 0} ${start} H ${modelChange ? 24 : 39}`
                      : `M ${gapBefore ? 8 : 0} ${start} H 44 Q 50 ${start} 50 ${start + bend} V ${end}`
                  }
                  strokeDasharray={effortMode && !row.from.effort ? '3 3' : undefined}
                  vectorEffect="non-scaling-stroke"
                  stroke="currentColor"
                  strokeWidth="2"
                  fill="none"
                  className={palette.get(row.from.id)}
                />
                <path
                  d={`M 50 ${end} H ${gapAfter ? 92 : 100}`}
                  strokeDasharray={effortMode && !row.to.effort ? '3 3' : undefined}
                  vectorEffect="non-scaling-stroke"
                  stroke="currentColor"
                  strokeWidth="2"
                  className={palette.get(row.to.id)}
                />
              </svg>
              <span
                aria-hidden
                className={cn(
                  'absolute left-1/2 size-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-current ring-2 ring-popover',
                  palette.get(row.to.id),
                  active && 'size-2.5 ring-4 ring-current/15'
                )}
                style={{ top: `${end / 16}rem` }}
              />
              <span className="max-w-full truncate tabular-nums">
                {at ? clock.format(at) : '—'}
              </span>
            </span>
          </Button>
        )
      })}
    </div>
  )
}
