// Cards' read-only components: text with simple Markdown, icons, data: images, metrics, key-value
// lists and tables.

import { ArrowDown, ArrowRight, ArrowUp, type LucideIcon } from 'lucide-react'
import { Fragment } from 'react'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { useNativeChatLinkClick } from '../../links/actions/native-chat-link-click-context'
import {
  orcaUiIcon,
  orcaUiInlineMarkdown,
  orcaUiKeyValues,
  orcaUiTable
} from '../../../../../../shared/native-chat/cards/orca-ui-component-view'
import { isOrcaUiSafeImageUrl } from '../../../../../../shared/native-chat/cards/orca-ui-surface'
import {
  orcaUiText,
  resolveOrcaUiString,
  resolveOrcaUiValue
} from '../../../../../../shared/native-chat/cards/orca-ui-resolve'
import type { NativeChatCardNodeProps } from './native-chat-cards-context'
import { nativeChatCardIcon } from './native-chat-card-icons'

function InlineMarkdown({ text }: { text: string }): React.JSX.Element {
  const onLinkClick = useNativeChatLinkClick()
  return (
    <>
      {orcaUiInlineMarkdown(text).map((part, index) => {
        switch (part.kind) {
          case 'text':
            return <Fragment key={index}>{part.text}</Fragment>
          case 'strong':
            return <strong key={index}>{part.text}</strong>
          case 'em':
            return <em key={index}>{part.text}</em>
          case 'code':
            return (
              <code
                key={index}
                className="rounded bg-chat-inline-code-surface px-1 font-mono text-chat-code"
              >
                {part.text}
              </code>
            )
          case 'link':
            return (
              <a
                // oxlint-disable-next-line react-doctor/no-array-index-as-key -- Parts are positional pieces of one string and never reorder.
                key={index}
                href={part.href}
                className="underline underline-offset-2"
                onClick={(event) => {
                  event.preventDefault()
                  onLinkClick?.(event, part.href)
                }}
              >
                {part.text}
              </a>
            )
        }
      })}
    </>
  )
}

function NativeChatCardText({ component, scope }: NativeChatCardNodeProps): React.JSX.Element {
  return (
    <div
      className={cn(
        'min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere]',
        component.variant === 'caption' ? 'text-xs text-muted-foreground' : 'text-sm'
      )}
    >
      <InlineMarkdown text={resolveOrcaUiString(component.text, scope)} />
    </div>
  )
}

function NativeChatCardIcon({
  component,
  scope
}: NativeChatCardNodeProps): React.JSX.Element | null {
  const icon = orcaUiIcon(component, scope)
  if (icon && 'svgPath' in icon) {
    return (
      <svg aria-hidden viewBox="0 0 24 24" className="size-4 shrink-0 fill-current">
        <path d={icon.svgPath} />
      </svg>
    )
  }
  return icon ? nativeChatCardIcon(icon.name, 'size-4 shrink-0') : null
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

function NativeChatCardImage({ component, scope }: NativeChatCardNodeProps): React.JSX.Element {
  const t = useTranslate()
  const url = resolveOrcaUiString(component.url, scope)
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
      alt={resolveOrcaUiString(component.description, scope)}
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

function NativeChatCardMetric({ component, scope }: NativeChatCardNodeProps): React.JSX.Element {
  const t = useTranslate()
  const trend = typeof component.trend === 'string' ? TREND[component.trend] : undefined
  const trendLabel =
    component.trend === 'up'
      ? t('components.native-chat.cards.trendUp', 'Up')
      : component.trend === 'down'
        ? t('components.native-chat.cards.trendDown', 'Down')
        : t('components.native-chat.cards.trendFlat', 'Flat')
  const delta = resolveOrcaUiString(component.delta, scope)
  const caption = resolveOrcaUiString(component.caption, scope)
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

function NativeChatCardKeyValue({ component, scope }: NativeChatCardNodeProps): React.JSX.Element {
  return (
    <dl className="grid min-w-0 grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
      {orcaUiKeyValues(component, scope).map((row, index) => (
        <Fragment key={index}>
          <dt className="text-muted-foreground">{row.label}</dt>
          <dd className="min-w-0 [overflow-wrap:anywhere]">{row.value}</dd>
        </Fragment>
      ))}
    </dl>
  )
}

function NativeChatCardTable({ component, scope }: NativeChatCardNodeProps): React.JSX.Element {
  const { caption, columns, rows } = orcaUiTable(component, scope)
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
                key={column.key}
                scope="col"
                className={cn(
                  'px-2 py-1 font-medium text-muted-foreground',
                  column.end ? 'text-right' : 'text-left'
                )}
              >
                {column.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((cells, index) => (
            // oxlint-disable-next-line react-doctor/no-array-index-as-key -- Table rows are positional data with no id of their own.
            <tr key={index} className="border-b border-border last:border-b-0">
              {cells.map((cell, column) => (
                <td
                  key={columns[column].key}
                  className={cn(
                    'px-2 py-1 align-top [overflow-wrap:anywhere]',
                    columns[column].end ? 'text-right tabular-nums' : 'text-left'
                  )}
                >
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export const NATIVE_CHAT_CARD_DISPLAY = {
  Text: NativeChatCardText,
  Icon: NativeChatCardIcon,
  Image: NativeChatCardImage,
  Metric: NativeChatCardMetric,
  KeyValue: NativeChatCardKeyValue,
  Table: NativeChatCardTable
}
