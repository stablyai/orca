import { useLayoutEffect, useRef } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { NativeChatRailItem } from './native-chat-message-rail-items'
import { nativeChatRailItemLabel } from './native-chat-rail-item-label'
import { nativeChatRailRowDisplay, type NativeChatRailResult } from './native-chat-rail-filter'
import type { RailSearch } from './NativeChatRailSearch'

const SEARCH_MATCH_PREFIX_CHARS = 42

function formatRowLabel(
  row: NativeChatRailItem,
  result: NativeChatRailResult | undefined,
  labelText: string
): React.ReactNode {
  if (!result?.match || result.item.id !== row.id) {
    return labelText
  }
  const display = nativeChatRailRowDisplay(labelText, result.match, SEARCH_MATCH_PREFIX_CHARS)
  const mark = display.mark
  if (!mark) {
    return labelText
  }
  return (
    <>
      {display.text.slice(0, mark.start)}
      <mark className="bg-transparent p-0 font-semibold text-theme-accent">
        {display.text.slice(mark.start, mark.end)}
      </mark>
      {display.text.slice(mark.end)}
    </>
  )
}

export function NativeChatRailSearchList({
  items,
  index,
  matches,
  search,
  onPick
}: {
  items: readonly NativeChatRailItem[]
  index: number
  matches: readonly NativeChatRailResult[] | null
  search: RailSearch
  onPick: (item: NativeChatRailItem) => void
}): React.JSX.Element {
  const t = useTranslate()
  const listRef = useRef<HTMLDivElement | null>(null)
  const initialMountRef = useRef(true)

  useLayoutEffect(() => {
    const selected = listRef.current?.querySelector<HTMLElement>(
      `[data-rail-search-index="${index}"]`
    )
    selected?.scrollIntoView?.({ block: initialMountRef.current ? 'center' : 'nearest' })
    initialMountRef.current = false
  }, [index, search.query])

  return (
    <div
      ref={listRef}
      id={`${search.panelId}-list`}
      role="listbox"
      aria-label={t('components.native-chat.railLabel', 'Your messages')}
      className="scrollbar-sleek scrollbar-sleek-persistent min-h-0 flex-1 overflow-y-auto overscroll-contain p-1.5"
      onWheel={(event) => event.stopPropagation()}
    >
      <div className="flex flex-col gap-0.5">
        {items.map((item, itemIndex) => {
          const selected = itemIndex === index
          const text = nativeChatRailItemLabel(item, t)
          const original = search.positions.get(item.id)
          return (
            <button
              key={item.id}
              type="button"
              id={`${search.panelId}-option-${itemIndex}`}
              role="option"
              aria-selected={selected}
              data-rail-search-index={itemIndex}
              tabIndex={-1}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => onPick(item)}
              className={cn(
                'flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2.5 py-2 text-left text-xs transition-colors',
                selected
                  ? 'bg-accent text-foreground'
                  : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground'
              )}
            >
              <span className="line-clamp-2 min-w-0 flex-1 wrap-anywhere">
                {formatRowLabel(item, matches?.[itemIndex], text)}
              </span>
              {original != null && (
                <span dir="ltr" className="shrink-0 text-2xs text-muted-foreground tabular-nums">
                  {original + 1}/{search.positions.size}
                </span>
              )}
            </button>
          )
        })}
      </div>
    </div>
  )
}
