// Live status kinds: spinner, shimmer, elapsed, progress, rate.
import type { TspDocNode } from '../../../../../shared/tsp/tsp-document-contract'
import {
  readEnum,
  readNumber,
  readString,
  readText,
  readTone
} from '../../../../../shared/tsp/tsp-prop-readers'
import { cn } from '@/lib/class-names'
import { useIntlLocale } from '@/i18n/use-translate'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { Progress } from '@/components/ui/progress'
import type { TspElementMap } from './tsp-element-types'
import { TspRichText } from './TspRichText'
import { TSP_TONE_TEXT_CLASS } from './tsp-tone-classes'
import { useTspElapsedMs } from './tsp-render-context'
import { tspBoxDomProps, useTspBoxProps } from './use-tsp-box-props'

function toneClass(node: TspDocNode): string {
  const tone = readTone(node.props)
  return tone ? TSP_TONE_TEXT_CLASS[tone] : ''
}

function TspSpinnerElement({ node }: { node: TspDocNode }): React.JSX.Element {
  const box = useTspBoxProps(node)
  const label = readText(node.props, 'label')
  return (
    <span
      {...tspBoxDomProps(box)}
      role="status"
      className={cn('inline-flex min-w-0 items-center gap-1.5', toneClass(node))}
    >
      <LoadingSpinner className="size-3.5" />
      {label.length > 0 ? <TspRichText spans={label} className="min-w-0 truncate" /> : null}
    </span>
  )
}

function TspShimmerElement({ node }: { node: TspDocNode }): React.JSX.Element {
  const box = useTspBoxProps(node)
  const spans = readText(node.props, 'spans')
  const shown = spans.length > 0 ? spans : readText(node.props, 'text')
  return (
    <span {...tspBoxDomProps(box)} className={cn('min-w-0 shimmer', toneClass(node))}>
      {shown.map((span) => span.t).join('')}
    </span>
  )
}

const pad2 = (value: number): string => String(value).padStart(2, '0')

/** `short`: `8s`, `1m 05s`, `2h 03m`; `clock`: `0:08`, `1:02:03`. */
export function formatTspElapsed(ms: number, format: 'short' | 'clock'): string {
  const total = Math.floor(ms / 1000)
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = total % 60
  if (format === 'clock') {
    return hours > 0 ? `${hours}:${pad2(minutes)}:${pad2(seconds)}` : `${minutes}:${pad2(seconds)}`
  }
  if (hours > 0) {
    return `${hours}h ${pad2(minutes)}m`
  }
  return minutes > 0 ? `${minutes}m ${pad2(seconds)}s` : `${seconds}s`
}

function TspElapsedElement({ node }: { node: TspDocNode }): React.JSX.Element {
  const box = useTspBoxProps(node)
  const stopped = readNumber(node.props, 'stopped')
  const live = useTspElapsedMs(node, 'age', stopped !== undefined)
  const format = readEnum(node.props, 'format', ['short', 'clock']) ?? 'short'
  return (
    <span
      {...tspBoxDomProps(box)}
      className={cn('tabular-nums whitespace-nowrap', toneClass(node))}
    >
      {formatTspElapsed(stopped ?? live, format)}
    </span>
  )
}

function TspProgressElement({ node }: { node: TspDocNode }): React.JSX.Element {
  const box = useTspBoxProps(node)
  const value = readNumber(node.props, 'value')
  const label = readText(node.props, 'label')
  return (
    <span {...tspBoxDomProps(box)} className="flex min-w-16 flex-1 items-center gap-2">
      {value === undefined ? (
        <span
          role="progressbar"
          className="relative h-1.5 w-full overflow-hidden rounded-full bg-primary/20"
        >
          <span className="absolute inset-y-0 left-0 w-1/3 animate-pulse rounded-full bg-primary motion-reduce:animate-none" />
        </span>
      ) : (
        <Progress value={Math.max(0, Math.min(1, value)) * 100} className="h-1.5" />
      )}
      {label.length > 0 ? (
        <TspRichText
          spans={label}
          className="shrink-0 text-xs tabular-nums text-chat-foreground-faint"
        />
      ) : null}
    </span>
  )
}

function TspRateElement({ node }: { node: TspDocNode }): React.JSX.Element {
  const box = useTspBoxProps(node)
  const value = readNumber(node.props, 'value') ?? 0
  const unit = readString(node.props, 'unit')
  const locale = useIntlLocale()
  return (
    <span
      {...tspBoxDomProps(box)}
      className={cn('tabular-nums whitespace-nowrap', toneClass(node))}
    >
      {value.toLocaleString(locale, { maximumFractionDigits: 1 })}
      {unit ? ` ${unit}` : ''}
    </span>
  )
}

export const TSP_STATUS_ELEMENTS: TspElementMap = {
  spinner: TspSpinnerElement,
  shimmer: TspShimmerElement,
  elapsed: TspElapsedElement,
  progress: TspProgressElement,
  rate: TspRateElement
}
