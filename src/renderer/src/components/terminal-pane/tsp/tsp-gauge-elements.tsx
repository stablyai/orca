// Value gauges: meter (bar, ring, blocks, wave), chart (bars, spark, heatmap, scatter) and the effort glyph.
import { Flame } from 'lucide-react'
import type { TspDocNode, TspPropBag } from '../../../../../shared/tsp/tsp-document-contract'
import {
  isTspRecord,
  readArray,
  readBoolean,
  readEnum,
  readNumber,
  readRecord,
  readString,
  readStringArray,
  readText,
  readTone,
  type TspTone
} from '../../../../../shared/tsp/tsp-prop-readers'
import { cn } from '@/lib/class-names'
import type { TspElementMap } from './tsp-element-types'
import { TspRichText } from './TspRichText'
import { TspNamedIcon } from './tsp-named-icon'
import { TSP_TONE_DOT_CLASS } from './tsp-tone-classes'
import { tspBoxDomProps, useTspBoxProps } from './use-tsp-box-props'

const TONE_STROKE_CLASS: Readonly<Record<TspTone, string>> = {
  neutral: 'stroke-chat-foreground-faint',
  accent: 'stroke-chat-foreground-strong',
  info: 'stroke-chat-foreground-strong',
  success: 'stroke-status-success',
  warning: 'stroke-status-warning',
  error: 'stroke-destructive',
  pending: 'stroke-agent-working',
  muted: 'stroke-chat-foreground-faint',
  user: 'stroke-chat-sender'
}

const clamp01 = (value: number): number => Math.max(0, Math.min(1, value))
const percent = (value: number): string => `${clamp01(value) * 100}%`

const METER_WIDTH = { sm: 'w-12', md: 'w-20', lg: 'w-32' } as const
const PART_FILLS = [
  'bg-chat-foreground-strong',
  'bg-chat-foreground-faint',
  'bg-muted-foreground/60',
  'bg-muted-foreground/35'
]

function meterTone(props: TspPropBag, value: number | undefined): TspTone {
  const thresholds = readRecord(props, 'thresholds')
  const bad = thresholds ? readNumber(thresholds, 'bad') : undefined
  const warn = thresholds ? readNumber(thresholds, 'warn') : undefined
  if (value !== undefined && bad !== undefined && value >= bad) {
    return 'error'
  }
  if (value !== undefined && warn !== undefined && value >= warn) {
    return 'warning'
  }
  return readTone(props) ?? 'neutral'
}

function MeterBar({
  props,
  value,
  fill
}: {
  props: TspPropBag
  value: number | undefined
  fill: string
}): React.JSX.Element {
  const parts = readArray(props, 'parts').filter(isTspRecord)
  const marks = mergeCloseMarks(readArray(props, 'marks').filter(isTspRecord))
  const size = readEnum(props, 'size', ['sm', 'md', 'lg']) ?? 'md'
  return (
    <span
      className={cn(
        'relative h-1.5 shrink-0 rounded-full bg-muted',
        METER_WIDTH[size],
        readNumber(props, 'grow') && 'w-auto flex-1'
      )}
    >
      <span className="absolute inset-0 flex overflow-hidden rounded-full">
        {parts.length > 0
          ? parts.map((part, index) => (
              <span
                key={index}
                title={readString(part, 'label')}
                className={cn(
                  'h-full',
                  PART_FILLS[index % PART_FILLS.length],
                  readBoolean(part, 'hatch') && 'opacity-50'
                )}
                style={{ width: percent(readNumber(part, 'value') ?? 0) }}
              />
            ))
          : value !== undefined && (
              // A sliver of use still shows as a dot.
              <span
                className={cn('h-full rounded-full', fill)}
                style={{ width: percent(value), minWidth: value > 0 ? '0.375rem' : 0 }}
              />
            )}
      </span>
      {marks.map((mark) => (
        // A faint tick within the track: thresholds read as part of the bar, not as a glyph.
        <span
          key={mark.at}
          title={mark.title}
          className="absolute inset-y-0 w-px bg-chat-foreground-faint opacity-60"
          style={{ left: percent(mark.at) }}
        />
      ))}
    </span>
  )
}

/** Marks closer than a notch's width draw as one, their titles joined. */
function mergeCloseMarks(
  marks: readonly Readonly<Record<string, unknown>>[]
): { at: number; title: string | undefined }[] {
  const merged: { at: number; title: string | undefined }[] = []
  const sorted = marks
    .map((mark) => ({ at: readNumber(mark, 'at') ?? 0, title: readString(mark, 'title') }))
    .sort((a, b) => a.at - b.at)
  for (const mark of sorted) {
    const last = merged.at(-1)
    if (last && mark.at - last.at < 0.06) {
      last.title = [last.title, mark.title].filter(Boolean).join('\n') || undefined
    } else {
      merged.push({ ...mark })
    }
  }
  return merged
}

function MeterRing({
  value,
  tone
}: {
  value: number | undefined
  tone: TspTone
}): React.JSX.Element {
  const circumference = 2 * Math.PI * 6
  return (
    <svg viewBox="0 0 16 16" aria-hidden className="size-3.5 shrink-0 -rotate-90">
      <circle cx="8" cy="8" r="6" fill="none" strokeWidth="2.5" className="stroke-muted" />
      {value !== undefined ? (
        <circle
          cx="8"
          cy="8"
          r="6"
          fill="none"
          strokeWidth="2.5"
          strokeDasharray={`${clamp01(value) * circumference} ${circumference}`}
          className={TONE_STROKE_CLASS[tone]}
        />
      ) : null}
    </svg>
  )
}

function MeterBlocks({
  props,
  value,
  fill
}: {
  props: TspPropBag
  value: number | undefined
  fill: string
}): React.JSX.Element {
  const steps = Math.max(1, Math.min(20, Math.round(readNumber(props, 'steps') ?? 5)))
  const filled = Math.round(clamp01(value ?? 0) * steps)
  return (
    <span aria-hidden className="flex shrink-0 gap-0.5">
      {Array.from({ length: steps }, (_, index) => (
        <span
          key={index}
          className={cn('size-1.5 rounded-[1px]', index < filled ? fill : 'bg-muted')}
        />
      ))}
    </span>
  )
}

function MeterWave({
  props,
  value,
  fill
}: {
  props: TspPropBag
  value: number | undefined
  fill: string
}): React.JSX.Element {
  const peaks = readArray(props, 'peaks').filter((peak): peak is number => typeof peak === 'number')
  const bars =
    peaks.length > 0
      ? peaks
      : Array.from(
          { length: 12 },
          (_, index) => clamp01(value ?? 0) * (0.4 + 0.6 * Math.abs(Math.sin(index)))
        )
  return (
    <span aria-hidden className="flex h-4 shrink-0 items-center gap-px">
      {bars.map((peak, index) => (
        <span
          key={index}
          className={cn('w-0.5 rounded-full', fill)}
          style={{ height: `${Math.max(12, clamp01(peak) * 100)}%` }}
        />
      ))}
    </span>
  )
}

function TspMeterElement({ node }: { node: TspDocNode }): React.JSX.Element {
  const box = useTspBoxProps(node)
  const value = readNumber(node.props, 'value')
  const tone = meterTone(node.props, value)
  const fill = TSP_TONE_DOT_CLASS[tone]
  const style = readEnum(node.props, 'style', ['bar', 'ring', 'blocks', 'wave']) ?? 'bar'
  const label = readText(node.props, 'label')
  const total = readText(node.props, 'total')
  return (
    <span
      {...tspBoxDomProps(box)}
      role="meter"
      aria-valuenow={value === undefined ? undefined : Math.round(clamp01(value) * 100)}
      aria-valuemin={0}
      aria-valuemax={100}
      className={cn(
        'inline-flex min-w-0 items-center gap-1.5 text-xs tabular-nums text-chat-foreground-faint',
        box.clickable && 'cursor-pointer hover:text-chat-foreground-strong'
      )}
    >
      {style === 'ring' ? <MeterRing value={value} tone={tone} /> : null}
      {style === 'blocks' ? <MeterBlocks props={node.props} value={value} fill={fill} /> : null}
      {style === 'wave' ? <MeterWave props={node.props} value={value} fill={fill} /> : null}
      {style === 'bar' ? <MeterBar props={node.props} value={value} fill={fill} /> : null}
      {label.length > 0 ? <TspRichText spans={label} className="whitespace-nowrap" /> : null}
      {total.length > 0 ? (
        <>
          <span aria-hidden>/</span>
          <TspRichText spans={total} className="whitespace-nowrap" />
        </>
      ) : null}
    </span>
  )
}

const DEFAULT_EFFORT_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']

function TspEffortElement({ node }: { node: TspDocNode }): React.JSX.Element {
  const box = useTspBoxProps(node)
  const level = readString(node.props, 'level') ?? 'auto'
  const listed = readStringArray(node.props, 'levels')
  const rungs = (listed.length > 0 ? listed : DEFAULT_EFFORT_LEVELS).filter(
    (name) => name !== 'auto' && name !== 'off'
  )
  const rung = rungs.indexOf(level)
  const circumference = 2 * Math.PI * 5.5
  const filled = rung === -1 ? 0 : (rung + 1) / rungs.length
  return (
    <span
      {...tspBoxDomProps(box)}
      aria-label={readString(node.props, 'aria') ?? readString(node.props, 'title') ?? level}
      className={cn(
        'inline-flex shrink-0 items-center text-chat-foreground-faint',
        box.clickable && 'cursor-pointer hover:text-chat-foreground-strong'
      )}
    >
      {level === 'max' ? (
        <Flame
          aria-hidden
          className="size-3.5 text-status-warning-text motion-safe:animate-pulse"
        />
      ) : level === 'persistent' ? (
        <TspNamedIcon name="loop" />
      ) : (
        <svg viewBox="0 0 16 16" aria-hidden className="size-3.5 -rotate-90">
          <circle
            cx="8"
            cy="8"
            r="5.5"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeDasharray={rung === -1 && level !== 'off' ? '2 2' : undefined}
            opacity={0.45}
          />
          {filled > 0 ? (
            <circle
              cx="8"
              cy="8"
              r="5.5"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.5"
              strokeDasharray={`${filled * circumference} ${circumference}`}
            />
          ) : null}
        </svg>
      )}
    </span>
  )
}

export const TSP_GAUGE_ELEMENTS: TspElementMap = {
  meter: TspMeterElement,
  effort: TspEffortElement
}
