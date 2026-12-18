import { ChevronDown, ChevronRight } from 'lucide-react'
import type { TspDocNode } from '../../../../../shared/tsp/tsp-document-contract'
import {
  isTspRecord,
  readArray,
  readEnum,
  readString,
  readStringArray,
  readTone,
  spansToPlainText,
  toTspSpans,
  type TspTone
} from '../../../../../shared/tsp/tsp-prop-readers'
import { cn } from '@/lib/class-names'
import { Badge } from '@/components/ui/badge'
import { ShortcutKeyCombo } from '@/components/ui/ShortcutKeyCombo'
import type { TspElementMap } from './tsp-element-types'
import { TspRichText } from './TspRichText'
import { TspNamedIcon } from './tsp-named-icon'
import { tspWithContentKeys } from './tsp-content-keys'
import { TSP_GAUGE_ELEMENTS } from './tsp-gauge-elements'
import { TSP_CHART_ELEMENTS } from './tsp-chart-element'
import { TSP_IMAGE_ELEMENTS } from './TspImageElement'
import { TSP_JSON_ELEMENTS } from './TspJsonElement'
import { TSP_STATUS_ELEMENTS } from './tsp-status-elements'
import { tspKeyCaps, tspKeyLabel } from './tsp-key-labels'
import { keepTerminalFocus } from './tsp-click-action'
import { tspComposerPartClass } from './tsp-composer-part-classes'
import { TSP_TONE_TEXT_CLASS } from './tsp-tone-classes'
import { useTspDispatch } from './tsp-render-context'
import { tspBoxDomProps, useTspBoxProps } from './use-tsp-box-props'

function TspKvElement({ node }: { node: TspDocNode }): React.JSX.Element {
  const box = useTspBoxProps(node)
  const items = readArray(node.props, 'items').filter(isTspRecord)
  const inline = readString(node.props, 'layout') === 'inline'
  return (
    <dl
      {...tspBoxDomProps(box)}
      className={cn(
        'm-0 min-w-0 text-xs',
        inline
          ? 'flex flex-wrap gap-x-3 gap-y-0.5'
          : 'grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1'
      )}
    >
      {tspWithContentKeys(items, (entry) => spansToPlainText(toTspSpans(entry.k))).map(
        ({ item, key }) => (
          <div key={key} className={inline ? 'flex min-w-0 gap-1' : 'contents'}>
            <dt className="text-chat-foreground-faint">
              <TspRichText spans={toTspSpans(item.k)} />
            </dt>
            <dd className="m-0 min-w-0 text-chat-foreground">
              <TspRichText spans={toTspSpans(item.v)} />
            </dd>
          </div>
        )
      )}
    </dl>
  )
}

const ALIGN_CLASS = { start: 'text-left', center: 'text-center', end: 'text-right' } as const

function TspTableElement({ node }: { node: TspDocNode }): React.JSX.Element {
  const box = useTspBoxProps(node)
  const cols = readArray(node.props, 'cols').flatMap((entry) => {
    const id = isTspRecord(entry) ? readString(entry, 'id') : undefined
    return isTspRecord(entry) && id
      ? [
          {
            id,
            head: toTspSpans(entry.head),
            align: readEnum(entry, 'align', ['start', 'center', 'end']) ?? 'start',
            truncate: entry.truncate !== undefined
          }
        ]
      : []
  })
  const rows = readArray(node.props, 'rows').flatMap((row) => {
    const id = isTspRecord(row) ? readString(row, 'id') : undefined
    return isTspRecord(row) && id ? [{ id, cells: isTspRecord(row.cells) ? row.cells : {} }] : []
  })
  const hasHead = cols.some((col) => col.head.length > 0)
  return (
    <div {...tspBoxDomProps(box)} className="scrollbar-sleek min-w-0 overflow-x-auto">
      <table className="w-full border-collapse text-xs">
        {hasHead ? (
          <thead>
            <tr className="border-b border-border">
              {cols.map((col) => (
                <th
                  key={col.id}
                  scope="col"
                  className={cn(
                    'px-2 py-1 font-medium text-chat-foreground-faint first:pl-0',
                    ALIGN_CLASS[col.align]
                  )}
                >
                  <TspRichText spans={col.head} />
                </th>
              ))}
            </tr>
          </thead>
        ) : null}
        <tbody>
          {rows.map(({ id, cells }) => {
            return (
              <tr key={id} className="border-b border-border/50 last:border-0">
                {cols.map((col) => (
                  <td
                    key={col.id}
                    className={cn(
                      'px-2 py-1 align-top tabular-nums first:pl-0',
                      ALIGN_CLASS[col.align],
                      col.truncate && 'max-w-0 truncate'
                    )}
                  >
                    <TspRichText
                      spans={toTspSpans(cells[col.id])}
                      className={cn(col.truncate && 'whitespace-nowrap')}
                    />
                  </td>
                ))}
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

function TreeBranch({
  entries,
  depth,
  onToggle
}: {
  entries: readonly unknown[]
  depth: number
  onToggle: (item: string, open: boolean) => void
}): React.JSX.Element {
  return (
    <ul
      role={depth === 0 ? 'tree' : 'group'}
      className={cn('m-0 list-none p-0', depth > 0 && 'ml-2 border-l border-border pl-2')}
    >
      {entries.filter(isTspRecord).flatMap((entry) => {
        const id = readString(entry, 'id')
        if (!id) {
          return []
        }
        const children = readArray(entry, 'children')
        const open = entry.open === true
        const icon = readString(entry, 'icon')
        const label = <TspRichText spans={toTspSpans(entry.label)} className="min-w-0" />
        return (
          <li key={id} role="treeitem" aria-expanded={children.length > 0 ? open : undefined}>
            {children.length > 0 ? (
              <button
                type="button"
                onMouseDown={keepTerminalFocus}
                onClick={() => onToggle(id, !open)}
                className="flex min-h-5.5 w-full items-center gap-1 rounded-sm text-left hover:bg-accent/20"
              >
                {open ? (
                  <ChevronDown
                    aria-hidden
                    className="size-3.5 shrink-0 text-chat-foreground-faint"
                  />
                ) : (
                  <ChevronRight
                    aria-hidden
                    className="size-3.5 shrink-0 text-chat-foreground-faint"
                  />
                )}
                {icon ? <TspNamedIcon name={icon} className="text-chat-foreground-faint" /> : null}
                {label}
              </button>
            ) : (
              <div className="flex min-h-5.5 items-center gap-1 pl-4.5">
                {icon ? <TspNamedIcon name={icon} className="text-chat-foreground-faint" /> : null}
                {label}
              </div>
            )}
            {children.length > 0 && open ? (
              <TreeBranch entries={children} depth={depth + 1} onToggle={onToggle} />
            ) : null}
          </li>
        )
      })}
    </ul>
  )
}

function TspTreeElement({ node }: { node: TspDocNode }): React.JSX.Element {
  const box = useTspBoxProps(node)
  const dispatch = useTspDispatch()
  return (
    <div {...tspBoxDomProps(box)} className="min-w-0 text-sm">
      <TreeBranch
        entries={readArray(node.props, 'nodes')}
        depth={0}
        onToggle={(item, open) => dispatch({ ev: 'toggle', id: node.id, open, item })}
      />
    </div>
  )
}

const BADGE_VARIANT: Readonly<
  Record<TspTone, 'compactSubtle' | 'success' | 'warning' | 'compactOutline' | 'destructive'>
> = {
  neutral: 'compactSubtle',
  muted: 'compactSubtle',
  accent: 'compactOutline',
  info: 'compactOutline',
  user: 'compactOutline',
  pending: 'compactSubtle',
  success: 'success',
  warning: 'warning',
  error: 'destructive'
}

function TspBadgeElement({ node }: { node: TspDocNode }): React.JSX.Element {
  const box = useTspBoxProps(node)
  const tone = readTone(node.props) ?? 'neutral'
  return (
    <Badge {...tspBoxDomProps(box)} variant={BADGE_VARIANT[tone]}>
      {readString(node.props, 'text') ?? ''}
    </Badge>
  )
}

function TspKbdElement({ node }: { node: TspDocNode }): React.JSX.Element {
  const box = useTspBoxProps(node)
  const caps = tspKeyCaps(readStringArray(node.props, 'keys'))
  return (
    <span
      {...tspBoxDomProps(box)}
      className={cn(
        'inline-flex shrink-0',
        box.clickable && 'cursor-pointer',
        tspComposerPartClass(node)
      )}
    >
      <ShortcutKeyCombo keys={caps.map((key) => tspKeyLabel(key))} size="compact" />
    </span>
  )
}

function TspIconElement({ node }: { node: TspDocNode }): React.JSX.Element | null {
  const box = useTspBoxProps(node)
  const name = readString(node.props, 'name')
  const tone = readTone(node.props)
  if (!name) {
    return null
  }
  return (
    <span
      {...tspBoxDomProps(box)}
      role={box['aria-label'] ? 'img' : undefined}
      className={cn(
        'inline-flex shrink-0 items-center justify-center',
        tone && TSP_TONE_TEXT_CLASS[tone],
        box.clickable &&
          'size-6 cursor-pointer rounded-md text-chat-foreground-faint transition-colors hover:bg-accent hover:text-accent-foreground',
        tspComposerPartClass(node)
      )}
    >
      <TspNamedIcon name={name} />
    </span>
  )
}

export const TSP_DATA_ELEMENTS: TspElementMap = {
  kv: TspKvElement,
  table: TspTableElement,
  tree: TspTreeElement,
  badge: TspBadgeElement,
  kbd: TspKbdElement,
  icon: TspIconElement,
  ...TSP_JSON_ELEMENTS,
  ...TSP_IMAGE_ELEMENTS,
  ...TSP_STATUS_ELEMENTS,
  ...TSP_GAUGE_ELEMENTS,
  ...TSP_CHART_ELEMENTS
}
