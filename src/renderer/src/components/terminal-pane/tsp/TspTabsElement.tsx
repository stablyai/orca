import { X } from 'lucide-react'
import type { TspDocNode } from '../../../../../shared/tsp/tsp-document-contract'
import {
  isTspRecord,
  readArray,
  readEnum,
  readString,
  readText,
  readTone,
  type TspSpan,
  type TspTone
} from '../../../../../shared/tsp/tsp-prop-readers'
import { cn } from '@/lib/class-names'
import { TspRichText } from './TspRichText'
import { keepTerminalFocus } from './tsp-click-action'
import { tspBoxStyle } from './tsp-layout-styles'
import { TspNamedIcon } from './tsp-named-icon'
import { useTspDispatch } from './tsp-render-context'
import { TSP_TONE_TEXT_CLASS } from './tsp-tone-classes'

type TabView = {
  id: string
  label: readonly TspSpan[]
  icon?: string
  tone?: TspTone
  badge?: string
  title?: string
  aria?: string
  close?: string
}

function readTabs(node: TspDocNode): TabView[] {
  const tabs: TabView[] = []
  for (const entry of readArray(node.props, 'items')) {
    const id = isTspRecord(entry) ? readString(entry, 'id') : undefined
    if (isTspRecord(entry) && id) {
      tabs.push({
        id,
        label: readText(entry, 'label'),
        icon: readString(entry, 'icon'),
        tone: readTone(entry),
        badge: readString(entry, 'badge'),
        title: readString(entry, 'title'),
        aria: readString(entry, 'aria'),
        close: readString(entry, 'close')
      })
    }
  }
  return tabs
}

/** A tab strip: a click sends `select` with the tab's id; a tab's × sends `close-tab` with it as `value`. */
export function TspTabsElement({ node }: { node: TspDocNode }): React.JSX.Element {
  const dispatch = useTspDispatch()
  const tabs = readTabs(node)
  const active = readString(node.props, 'active')
  const segmented =
    readEnum(node.props, 'variant', ['underline', 'segmented'] as const) === 'segmented'
  return (
    <div
      role="tablist"
      data-tsp-id={node.id}
      data-tsp-kind="tabs"
      aria-label={readString(node.props, 'aria')}
      style={tspBoxStyle(node.props)}
      className={cn(
        'flex min-w-0 items-center overflow-x-auto scrollbar-none',
        segmented ? 'w-fit gap-0.5 rounded-lg bg-muted/60 p-0.5' : 'gap-1 border-b border-border'
      )}
    >
      {tabs.map((tab) => {
        const isActive = tab.id === active
        return (
          <div
            key={tab.id}
            className={cn(
              'group/tsp-tab relative flex shrink-0 items-center',
              segmented
                ? cn('rounded-md', isActive && 'bg-background shadow-xs')
                : cn('-mb-px border-b-2', isActive ? 'border-foreground' : 'border-transparent')
            )}
          >
            <button
              type="button"
              role="tab"
              aria-selected={isActive}
              aria-label={tab.aria}
              title={tab.title}
              onMouseDown={keepTerminalFocus}
              onClick={() => dispatch({ ev: 'select', id: node.id, item: tab.id })}
              className={cn(
                'flex h-7 cursor-pointer items-center gap-1.5 px-2.5 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
                segmented ? 'rounded-md' : 'rounded-t-md',
                isActive
                  ? 'font-medium text-foreground'
                  : 'text-muted-foreground hover:text-foreground',
                tab.close && 'pr-1'
              )}
            >
              {tab.icon ? (
                <TspNamedIcon
                  name={tab.icon}
                  className={cn('size-3.5', tab.tone && TSP_TONE_TEXT_CLASS[tab.tone])}
                />
              ) : null}
              <TspRichText spans={tab.label} className="whitespace-pre" />
              {tab.badge ? (
                <span className="tabular-nums text-muted-foreground">{tab.badge}</span>
              ) : null}
            </button>
            {tab.close ? (
              <button
                type="button"
                aria-label={tab.close}
                title={tab.close}
                onMouseDown={keepTerminalFocus}
                onClick={() =>
                  dispatch({ ev: 'action', id: node.id, act: 'close-tab', value: tab.id })
                }
                className="mr-1 flex size-4 cursor-pointer items-center justify-center rounded text-muted-foreground opacity-0 transition-opacity group-hover/tsp-tab:opacity-100 hover:bg-accent hover:text-foreground focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <X aria-hidden className="size-3" />
              </button>
            ) : null}
          </div>
        )
      })}
    </div>
  )
}
