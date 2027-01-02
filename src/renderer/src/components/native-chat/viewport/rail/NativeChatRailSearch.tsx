import { useLayoutEffect, useRef } from 'react'
import { ChevronDown, ChevronUp, Search, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'

export type RailSearch = {
  panelId: string
  query: string
  /** Opened by a resting pointer: focus stays where the person types. */
  hover: boolean
  /** Driven by keys, so the highlighted result shows what hovering it would. */
  keyboard: boolean
  positions: ReadonlyMap<string, number>
  onQuery: (value: string) => void
  onMove: (index: number) => void
  onArrow: (index: number) => void
  onClose: () => void
  onFocusLeave: () => void
}

export function NativeChatRailSearch({
  search,
  index,
  count,
  onEnter
}: {
  search: RailSearch
  index: number
  count: number
  onEnter: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const input = useRef<HTMLInputElement | null>(null)
  const { hover } = search
  useLayoutEffect(() => {
    if (!hover) {
      input.current?.focus({ preventScroll: true })
    }
  }, [hover])
  const label = t('components.native-chat.railFilterPlaceholder', 'Filter your messages')
  const previous = t('components.native-chat.find.previousMatch', 'Previous match')
  const next = t('components.native-chat.find.nextMatch', 'Next match')
  const close = t('components.native-chat.find.close', 'Close')
  return (
    <div className="flex h-10 shrink-0 items-center gap-1 border-b border-border pr-2 pl-3 animate-in fade-in-0 motion-reduce:animate-none">
      <Search className="size-3.5 shrink-0 text-muted-foreground" />
      <Input
        ref={input}
        surface="embedded"
        density="compact"
        className="flex-1"
        autoComplete="off"
        value={search.query}
        placeholder={label}
        aria-label={label}
        role="combobox"
        aria-controls={`${search.panelId}-list`}
        aria-expanded
        aria-autocomplete="list"
        aria-activedescendant={count ? `${search.panelId}-option-${index}` : undefined}
        onChange={(event) => search.onQuery(event.target.value)}
        onBlur={(event) => {
          if (event.relatedTarget !== null || document.hasFocus()) {
            search.onFocusLeave()
          }
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) {
            return
          }
          if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            if (search.query) {
              search.onQuery('')
            } else {
              search.onClose()
            }
          } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault()
            event.stopPropagation()
            search.onArrow(index + (event.key === 'ArrowDown' ? 1 : -1))
          } else if (event.key === 'Enter') {
            event.preventDefault()
            onEnter()
          }
        }}
      />
      {search.query.trim() && (
        <span role="status" className="pr-1 text-xs text-muted-foreground tabular-nums">
          <span aria-hidden>{count}</span>
          <span className="sr-only">
            {t('components.native-chat.railMatchCount', '{{count}} of {{total}}', {
              count,
              total: search.positions.size
            })}
          </span>
        </span>
      )}
      <Button
        type="button"
        variant="ghost-muted"
        size="icon-xs"
        tabIndex={-1}
        aria-label={previous}
        title={previous}
        disabled={index <= 0}
        onClick={() => search.onMove(index - 1)}
      >
        <ChevronUp className="size-3.5" />
      </Button>
      <Button
        type="button"
        variant="ghost-muted"
        size="icon-xs"
        tabIndex={-1}
        aria-label={next}
        title={next}
        disabled={index >= count - 1}
        onClick={() => search.onMove(index + 1)}
      >
        <ChevronDown className="size-3.5" />
      </Button>
      <Button
        type="button"
        variant="ghost-muted"
        size="icon-xs"
        tabIndex={-1}
        aria-label={close}
        title={close}
        onClick={search.onClose}
      >
        <X className="size-3.5" />
      </Button>
    </div>
  )
}
