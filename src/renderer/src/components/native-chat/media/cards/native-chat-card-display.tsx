// Cards' read-only components: text with simple Markdown, icons, data: images, metrics, key-value
// lists and tables.

import { ArrowDown, ArrowRight, ArrowUp, type LucideIcon } from 'lucide-react'
import { Fragment } from 'react'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { useNativeChatLinkClick } from '../../links/actions/native-chat-link-click-context'
import { isOrcaUiObject } from '../../../../../../shared/native-chat/cards/orca-ui-data-model'
import { isOrcaUiSafeImageUrl } from '../../../../../../shared/native-chat/cards/orca-ui-surface'
import {
  orcaUiText,
  resolveOrcaUiString,
  resolveOrcaUiValue
} from '../../../../../../shared/native-chat/cards/orca-ui-resolve'
import type { NativeChatCardNodeProps } from './native-chat-card-render-context'
import { nativeChatCardIcon } from './native-chat-card-icons'

const INLINE =
  /(\*\*[^*]+\*\*|\*[^*\s][^*]*\*|_[^_\s][^_]*_|`[^`]+`|\[[^\]]+\]\(https?:\/\/[^)\s]+\))/g

/** A2UI Text's "simple Markdown": bold, italics, code and http(s) links; never HTML. */
function InlineMarkdown({ text }: { text: string }): React.JSX.Element {
  const onLinkClick = useNativeChatLinkClick()
  return (
    <>
      {text.split(INLINE).map((part, index) => {
        if (index % 2 === 0) {
          return <Fragment key={index}>{part}</Fragment>
        }
        if (part.startsWith('**')) {
          return <strong key={index}>{part.slice(2, -2)}</strong>
        }
        if (part.startsWith('`')) {
          return (
            <code
              key={index}
              className="rounded bg-chat-inline-code-surface px-1 font-mono text-chat-code"
            >
              {part.slice(1, -1)}
            </code>
          )
        }
        if (part.startsWith('[')) {
          const label = part.slice(1, part.indexOf(']('))
          const href = part.slice(part.indexOf('](') + 2, -1)
          return (
            <a
              key={index}
              href={href}
              className="underline underline-offset-2"
              onClick={(event) => {
                event.preventDefault()
                onLinkClick?.(event, href)
              }}
            >
              {label}
            </a>
          )
        }
        return <em key={index}>{part.slice(1, -1)}</em>
      })}
    </>
  )
}

export function NativeChatCardText({
  component,
  scope
}: NativeChatCardNodeProps): React.JSX.Element {
  const text = resolveOrcaUiString(component.text, scope)
  return (
    <div
      className={cn(
        'min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere]',
        component.variant === 'caption' ? 'text-xs text-muted-foreground' : 'text-sm'
      )}
    >
      <InlineMarkdown text={text} />
    </div>
  )
}

export function NativeChatCardIcon({
  component,
  scope
}: NativeChatCardNodeProps): React.JSX.Element | null {
  const name =
    isOrcaUiObject(component.name) && '@path' in component.name
      ? resolveOrcaUiValue(component.name, scope)
      : component.name
  if (isOrcaUiObject(name) && name.svgPath !== undefined) {
    return (
      <svg aria-hidden viewBox="0 0 24 24" className="size-4 shrink-0 fill-current">
        <path d={resolveOrcaUiString(name.svgPath, scope)} />
      </svg>
    )
  }
  return typeof name === 'string' ? nativeChatCardIcon(name, 'size-4 shrink-0') : null
}

const IMAGE_SIZE: Record<string, string> = {
  icon: 'size-6',
  avatar: 'size-10 rounded-full',
  smallFeature: 'max-h-24',
  mediumFeature: 'max-h-48',
  largeFeature: 'max-h-80',
  header: 'max-h-40 w-full'
}
const IMAGE_FIT: Record<string, string> = {
  contain: 'object-contain',
  cover: 'object-cover',
  fill: 'object-fill',
  none: 'object-none',
  scaleDown: 'object-scale-down'
}

export function NativeChatCardImage({
  component,
  scope
}: NativeChatCardNodeProps): React.JSX.Element {
  const t = useTranslate()
  const url = resolveOrcaUiString(component.url, scope)
  const description = resolveOrcaUiString(component.description, scope)
  if (!isOrcaUiSafeImageUrl(url)) {
    return (
      <div className="rounded-md border border-dashed border-border px-2 py-1 text-xs text-muted-foreground">
        {t(
          'components.native-chat.cards.remoteImageBlocked',
          'Image not shown: cards show only images embedded in the card'
        )}
      </div>
    )
  }
  return (
    <img
      src={url}
      alt={description}
      className={cn(
        'max-w-full rounded-md',
        IMAGE_SIZE[String(component.variant)] ?? 'max-h-48',
        IMAGE_FIT[String(component.fit)] ?? 'object-contain'
      )}
    />
  )
}

const TREND: Record<string, { icon: LucideIcon; className: string }> = {
  up: { icon: ArrowUp, className: 'text-status-success' },
  down: { icon: ArrowDown, className: 'text-destructive' },
  flat: { icon: ArrowRight, className: 'text-muted-foreground' }
}

export function NativeChatCardMetric({
  component,
  scope
}: NativeChatCardNodeProps): React.JSX.Element {
  const t = useTranslate()
  const trend = typeof component.trend === 'string' ? TREND[component.trend] : undefined
  const trendLabel =
    component.trend === 'up'
      ? t('components.native-chat.cards.trendUp', 'Up')
      : component.trend === 'down'
        ? t('components.native-chat.cards.trendDown', 'Down')
        : t('components.native-chat.cards.trendFlat', 'Flat')
  const delta = component.delta === undefined ? '' : resolveOrcaUiString(component.delta, scope)
  const caption =
    component.caption === undefined ? '' : resolveOrcaUiString(component.caption, scope)
  const TrendIcon = trend?.icon
  return (
    <div className="flex min-w-24 flex-col gap-0.5">
      <div className="text-xs text-muted-foreground">
        {resolveOrcaUiString(component.label, scope)}
      </div>
      <div className="flex items-baseline gap-2">
        <span className="text-xl font-semibold tabular-nums">
          {orcaUiText(resolveOrcaUiValue(component.value, scope))}
        </span>
        {delta || trend ? (
          <span
            className={cn('inline-flex items-center gap-0.5 text-xs font-medium', trend?.className)}
          >
            {TrendIcon ? <TrendIcon aria-label={trendLabel} className="size-3" /> : null}
            {delta}
          </span>
        ) : null}
      </div>
      {caption ? <div className="text-xs text-muted-foreground">{caption}</div> : null}
    </div>
  )
}

export function NativeChatCardKeyValue({
  component,
  scope
}: NativeChatCardNodeProps): React.JSX.Element {
  const items = resolveOrcaUiValue(component.items, scope)
  const rows = Array.isArray(items) ? items.filter(isOrcaUiObject) : []
  return (
    <dl className="grid min-w-0 grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
      {rows.map((row, index) => (
        <Fragment key={index}>
          <dt className="text-muted-foreground">{resolveOrcaUiString(row.label, scope)}</dt>
          <dd className="min-w-0 [overflow-wrap:anywhere]">
            {orcaUiText(resolveOrcaUiValue(row.value, scope))}
          </dd>
        </Fragment>
      ))}
    </dl>
  )
}

const MAX_TABLE_ROWS = 200

export function NativeChatCardTable({
  component,
  scope
}: NativeChatCardNodeProps): React.JSX.Element {
  const columns = (Array.isArray(component.columns) ? component.columns : []).filter(isOrcaUiObject)
  const value = resolveOrcaUiValue(component.rows, scope)
  const rows = (Array.isArray(value) ? value : []).filter(isOrcaUiObject).slice(0, MAX_TABLE_ROWS)
  const caption =
    component.caption === undefined ? '' : resolveOrcaUiString(component.caption, scope)
  return (
    <div className="scrollbar-sleek min-w-0 overflow-x-auto rounded-md border border-border">
      <table className="w-full border-collapse text-sm">
        {caption ? (
          <caption className="px-2 py-1 text-left text-xs text-muted-foreground">{caption}</caption>
        ) : null}
        <thead>
          <tr className="border-b border-border bg-muted/50">
            {columns.map((column) => (
              <th
                key={String(column.key)}
                scope="col"
                className={cn(
                  'px-2 py-1 font-medium text-muted-foreground',
                  column.align === 'end' ? 'text-right' : 'text-left'
                )}
              >
                {resolveOrcaUiString(column.label, scope)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={index} className="border-b border-border last:border-b-0">
              {columns.map((column) => (
                <td
                  key={String(column.key)}
                  className={cn(
                    'px-2 py-1 align-top [overflow-wrap:anywhere]',
                    column.align === 'end' ? 'text-right tabular-nums' : 'text-left'
                  )}
                >
                  {orcaUiText(row[String(column.key)])}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
