// `chart`: bars, sparkline, heatmap and scatter drawn from series data.
import type { TspDocNode, TspPropBag } from '../../../../../shared/tsp/tsp-document-contract'
import {
  isTspRecord,
  readArray,
  readBoolean,
  readEnum,
  readNumber,
  readString,
  readStringArray,
  readText,
  readTone,
  type TspTone
} from '../../../../../shared/tsp/tsp-prop-readers'
import { cn } from '@/lib/class-names'
import { TspRichText } from './TspRichText'
import { TSP_TONE_DOT_CLASS } from './tsp-tone-classes'
import { tspBoxDomProps, useTspBoxProps } from './use-tsp-box-props'

const TONE_SVG_FILL_CLASS: Readonly<Record<TspTone, string>> = {
  neutral: 'fill-chat-foreground-faint',
  accent: 'fill-chat-foreground-strong',
  info: 'fill-chat-foreground-strong',
  success: 'fill-status-success',
  warning: 'fill-status-warning',
  error: 'fill-destructive',
  pending: 'fill-agent-working',
  muted: 'fill-chat-foreground-faint',
  user: 'fill-chat-sender'
}

const clamp01 = (value: number): number => Math.max(0, Math.min(1, value))

const CHART_HEIGHT = { sm: 'h-6', md: 'h-10', lg: 'h-16' } as const
const HEAT_CELL = { sm: 'size-2', md: 'size-2.5', lg: 'size-3' } as const

type Series = { value: number; title?: string; tone?: TspTone }[]

function readSeries(props: TspPropBag): Series {
  return readArray(props, 'series').flatMap((entry) => {
    if (!isTspRecord(entry)) {
      return []
    }
    const value = readNumber(entry, 'value')
    if (value === undefined) {
      return []
    }
    const label = readString(entry, 'label')
    return [{ value, title: readString(entry, 'title') ?? label, tone: readTone(entry) }]
  })
}

function ChartSeries({
  props,
  kind,
  size
}: {
  props: TspPropBag
  kind: 'bars' | 'spark'
  size: 'sm' | 'md' | 'lg'
}): React.JSX.Element {
  const series = readSeries(props)
  const min = readNumber(props, 'min') ?? 0
  const max =
    readNumber(props, 'max') ?? Math.max(min + 1e-9, ...series.map((point) => point.value))
  const scale = (value: number): number => clamp01((value - min) / (max - min || 1))
  if (kind === 'bars') {
    return (
      <div className={cn('flex w-full items-end gap-0.5', CHART_HEIGHT[size])}>
        {series.map((point, index) => (
          <span
            key={index}
            title={point.title}
            className={cn(
              'min-w-0.5 flex-1 rounded-t-sm',
              TSP_TONE_DOT_CLASS[point.tone ?? 'muted']
            )}
            style={{ height: `${Math.max(2, scale(point.value) * 100)}%` }}
          />
        ))}
      </div>
    )
  }
  const step = series.length > 1 ? 100 / (series.length - 1) : 100
  const points = series
    .map((point, index) => `${index * step},${(1 - scale(point.value)) * 100}`)
    .join(' ')
  return (
    <svg
      viewBox="0 0 100 100"
      preserveAspectRatio="none"
      aria-hidden
      className={cn('w-full overflow-visible text-chat-foreground-faint', CHART_HEIGHT[size])}
    >
      <polyline
        points={points}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  )
}

function ChartHeatmap({
  props,
  size
}: {
  props: TspPropBag
  size: 'sm' | 'md' | 'lg'
}): React.JSX.Element {
  const rows = readArray(props, 'cells').filter(Array.isArray)
  const labels = readStringArray(props, 'rows')
  return (
    <div className="flex flex-col gap-0.5">
      {rows.map((row, rowIndex) => (
        <div key={rowIndex} className="flex items-center gap-0.5">
          {labels.length > 0 ? (
            <span className="w-7 shrink-0 text-2xs text-chat-foreground-faint">
              {labels[rowIndex]}
            </span>
          ) : null}
          {row.map((cell: unknown, cellIndex: number) => (
            <span
              key={cellIndex}
              className={cn(
                'rounded-[2px]',
                HEAT_CELL[size],
                typeof cell === 'number' ? 'bg-chat-foreground-strong' : 'bg-muted'
              )}
              style={
                typeof cell === 'number' ? { opacity: 0.12 + clamp01(cell) * 0.88 } : undefined
              }
            />
          ))}
        </div>
      ))}
    </div>
  )
}

function ChartScatter({
  props,
  size
}: {
  props: TspPropBag
  size: 'sm' | 'md' | 'lg'
}): React.JSX.Element {
  const xLog = readBoolean(props, 'xLog') === true
  const points = readArray(props, 'points').flatMap((entry) => {
    if (!isTspRecord(entry)) {
      return []
    }
    const x = readNumber(entry, 'x')
    const y = readNumber(entry, 'y')
    if (x === undefined || y === undefined || (xLog && x <= 0)) {
      return []
    }
    return [
      {
        x: xLog ? Math.log10(x) : x,
        y,
        title: readString(entry, 'title') ?? readString(entry, 'label'),
        tone: readTone(entry)
      }
    ]
  })
  const span = (values: number[]): [number, number] => [Math.min(...values), Math.max(...values)]
  const [x0, x1] = span(points.map((point) => point.x))
  const [y0, y1] = span(points.map((point) => point.y))
  return (
    <svg
      viewBox="-4 -4 108 108"
      preserveAspectRatio="none"
      className={cn('w-full', size === 'lg' ? 'h-40' : size === 'md' ? 'h-28' : 'h-16')}
    >
      {points.map((point, index) => (
        <circle
          key={index}
          cx={((point.x - x0) / (x1 - x0 || 1)) * 100}
          cy={(1 - (point.y - y0) / (y1 - y0 || 1)) * 100}
          r="2"
          vectorEffect="non-scaling-stroke"
          className={TONE_SVG_FILL_CLASS[point.tone ?? 'muted']}
        >
          {point.title ? <title>{point.title}</title> : null}
        </circle>
      ))}
    </svg>
  )
}

function TspChartElement({ node }: { node: TspDocNode }): React.JSX.Element {
  const box = useTspBoxProps(node)
  const kind = readEnum(node.props, 'kind', ['heatmap', 'bars', 'spark', 'scatter']) ?? 'bars'
  const size = readEnum(node.props, 'size', ['sm', 'md', 'lg']) ?? 'md'
  const summary = readText(node.props, 'summary')
  return (
    <figure {...tspBoxDomProps(box)} className="m-0 flex min-w-0 flex-col gap-1">
      {kind === 'heatmap' ? <ChartHeatmap props={node.props} size={size} /> : null}
      {kind === 'scatter' ? <ChartScatter props={node.props} size={size} /> : null}
      {kind === 'bars' || kind === 'spark' ? (
        <ChartSeries props={node.props} kind={kind} size={size} />
      ) : null}
      {summary.length > 0 ? (
        <figcaption className="text-xs text-chat-foreground-faint">
          <TspRichText spans={summary} />
        </figcaption>
      ) : null}
    </figure>
  )
}

export const TSP_CHART_ELEMENTS = { chart: TspChartElement }
