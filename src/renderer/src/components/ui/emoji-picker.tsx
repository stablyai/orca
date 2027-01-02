import { useMemo, useRef, useState } from 'react'
import { Search } from 'lucide-react'
import {
  includesComposedSearchText,
  toSearchWords
} from '#shared/quick-open/quick-open-path-search'
import { getStandardEmojiShortcodeEntries } from '#shared/text/emoji-shortcode-catalog'
import '@/lib/workspace/display/workspace-emoji-shortcode-dataset-eager'
import { cn } from '@/lib/class-names'
import { PICKER_CONTENT_CLASS, PICKER_SCROLL_CLASS } from './picker-scroll-class'

type EmojiOption = {
  emoji: string
  normalizedEmoji: string
  label: string
  searchText: string
}

const OVERSCAN_ROWS = 4
let cachedOptions: readonly EmojiOption[] | null = null

function stripVariationSelector(value: string): string {
  return value.replaceAll('\ufe0f', '')
}

function emojiSortRank(emoji: string): number {
  const cp = emoji.codePointAt(0) ?? 0
  // Smileys & Emoticons first, then supplementary emoji blocks, then BMP symbols last.
  if (cp >= 0x1f600 && cp <= 0x1f64f) {
    return 0
  }
  if (cp >= 0x1f900 && cp <= 0x1faff) {
    return 1
  }
  if (cp >= 0x1f300 && cp <= 0x1f6ff) {
    return 2
  }
  if (cp >= 0x1f1e6 && cp <= 0x1f1ff) {
    return 4
  }
  return 3
}

function withEmojiPresentation(emoji: string): string {
  const cp = emoji.codePointAt(0) ?? 0
  if (cp < 0x10000 && !emoji.includes('\ufe0f') && !emoji.includes('\u200d')) {
    return `${emoji}\ufe0f`
  }
  return emoji
}

function getEmojiOptions(): readonly EmojiOption[] {
  if (cachedOptions) {
    return cachedOptions
  }
  const byEmoji = new Map<string, string[]>()
  for (const entry of getStandardEmojiShortcodeEntries()) {
    const existing = byEmoji.get(entry.emoji)
    if (existing) {
      existing.push(entry.shortcode)
    } else {
      byEmoji.set(entry.emoji, [entry.shortcode])
    }
  }
  const options: EmojiOption[] = []
  for (const [rawEmoji, shortcodes] of byEmoji) {
    const primary = shortcodes[0] ?? ''
    const emoji = withEmojiPresentation(rawEmoji)
    options.push({
      emoji,
      normalizedEmoji: stripVariationSelector(rawEmoji),
      label: primary.replaceAll('_', ' '),
      searchText: shortcodes.join(' ').replaceAll('_', ' ').toLowerCase()
    })
  }
  options.sort((a, b) => emojiSortRank(a.emoji) - emojiSortRank(b.emoji))
  cachedOptions = options
  return cachedOptions
}

type EmojiPickerProps = {
  onSelect: (emoji: string) => void
  searchPlaceholder: string
  height: number
  width?: number | string
  autoFocusSearch?: boolean
  compact?: boolean
  /** Nine square cells per row; the scrollbar sits in a 20px gutter the caller provides. */
  roomy?: boolean
  surface?: 'card' | 'popover' | 'transparent'
  showPreview?: boolean
  selectedEmoji?: string
}

export function EmojiPicker({
  onSelect,
  searchPlaceholder,
  height,
  width = '100%',
  autoFocusSearch = false,
  compact = false,
  roomy = false,
  surface = compact ? 'transparent' : 'card',
  showPreview = false,
  selectedEmoji
}: EmojiPickerProps): React.JSX.Element {
  const [query, setQuery] = useState('')
  const [scrollTop, setScrollTop] = useState(0)
  const scrollViewportRef = useRef<HTMLDivElement>(null)
  const [hovered, setHovered] = useState<EmojiOption | null>(null)

  const normalizedSelectedEmoji = selectedEmoji ? stripVariationSelector(selectedEmoji) : ''

  const filtered = useMemo(() => {
    const all = getEmojiOptions()
    const trimmed = query.trim()
    if (!trimmed) {
      return all
    }
    const words = toSearchWords(trimmed.replaceAll('_', ' '))
    const normalizedEmojiQuery = stripVariationSelector(trimmed)
    return all.filter(
      (option) =>
        (words.length > 0 &&
          words.every((word) => includesComposedSearchText(option.searchText, word))) ||
        option.normalizedEmoji === normalizedEmojiQuery
    )
  }, [query])

  const columns = roomy ? 9 : 8
  const rowCount = Math.ceil(filtered.length / columns)
  const rowHeight = compact && !roomy ? 30 : 36
  const totalHeight = rowCount * rowHeight
  const visibleRows = Math.ceil(height / rowHeight)
  const startRow = Math.max(0, Math.floor(scrollTop / rowHeight) - OVERSCAN_ROWS)
  const endRow = Math.min(rowCount, startRow + visibleRows + OVERSCAN_ROWS * 2)

  const selectedOption = normalizedSelectedEmoji
    ? getEmojiOptions().find((option) => option.normalizedEmoji === normalizedSelectedEmoji)
    : undefined
  const previewEmoji = hovered?.emoji ?? selectedEmoji ?? filtered[0]?.emoji ?? ''
  const previewLabel = hovered?.label ?? selectedOption?.label ?? ''

  return (
    <div
      className={cn(
        'flex flex-col overflow-hidden',
        roomy && '@container',
        surface === 'card' && 'bg-card text-card-foreground',
        surface === 'popover' && 'bg-popover text-popover-foreground',
        surface === 'transparent' && 'bg-transparent text-popover-foreground'
      )}
      style={{ height, width }}
    >
      <div className={cn('shrink-0', compact ? 'pb-1.5' : 'p-2 pb-1.5', roomy && 'pr-5 pb-3')}>
        <div className="relative flex items-center">
          <Search className="pointer-events-none absolute left-2.5 size-3.5 text-muted-foreground" />
          <input
            type="search"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value)
              // Keep the actual viewport and virtualized row state in sync when filtering.
              if (scrollViewportRef.current) {
                scrollViewportRef.current.scrollTop = 0
              }
              setScrollTop(0)
            }}
            placeholder={searchPlaceholder}
            aria-label={searchPlaceholder}
            autoFocus={autoFocusSearch}
            className={cn(
              'w-full rounded-md border border-border bg-input/60 pl-8 pr-2.5 text-xs text-foreground placeholder:text-muted-foreground outline-none transition-colors focus:border-ring',
              compact && !roomy ? 'h-7' : 'h-8',
              roomy && 'bg-transparent dark:bg-input/30'
            )}
          />
        </div>
      </div>

      <div
        ref={scrollViewportRef}
        onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
        className={cn(
          'scrollbar-sleek min-h-0 flex-1 overflow-y-auto',
          compact ? 'px-0' : 'px-1.5',
          roomy && PICKER_SCROLL_CLASS
        )}
      >
        {filtered.length === 0 ? (
          <div className="flex h-full items-center justify-center text-muted-foreground opacity-50 forced-colors:opacity-100">
            <Search className="size-5" />
          </div>
        ) : (
          <div
            className={cn('relative w-full', roomy && PICKER_CONTENT_CLASS)}
            style={{ height: totalHeight }}
          >
            {Array.from({ length: Math.max(0, endRow - startRow) }, (_, offset) => {
              const rowIndex = startRow + offset
              const startIndex = rowIndex * columns
              const rowItems = filtered.slice(startIndex, startIndex + columns)
              return (
                <div
                  key={rowIndex}
                  className={cn(
                    'absolute left-0 top-0 grid w-full',
                    roomy
                      ? 'grid-cols-[repeat(9,minmax(0,2rem))] content-start justify-between'
                      : 'grid-cols-8'
                  )}
                  style={{
                    height: rowHeight,
                    transform: `translateY(${rowIndex * rowHeight}px)`
                  }}
                >
                  {rowItems.map((option) => (
                    <button
                      key={option.emoji}
                      type="button"
                      title={option.label}
                      aria-label={option.label}
                      onClick={() => onSelect(option.emoji)}
                      onMouseEnter={() => setHovered(option)}
                      onFocus={() => setHovered(option)}
                      className={cn(
                        'flex items-center justify-center rounded-md leading-none transition-colors hover:bg-accent focus-visible:bg-accent focus-visible:outline-none',
                        compact && !roomy ? 'text-[18px]' : 'text-[20px]',
                        roomy && 'size-8 max-w-full',
                        normalizedSelectedEmoji !== '' &&
                          normalizedSelectedEmoji === option.normalizedEmoji &&
                          'bg-accent'
                      )}
                    >
                      {option.emoji}
                    </button>
                  ))}
                </div>
              )
            })}
          </div>
        )}
      </div>

      {showPreview ? (
        <div className="flex h-9 shrink-0 items-center gap-2 border-t border-border px-2.5 text-xs text-muted-foreground">
          <span className="text-lg leading-none">{previewEmoji}</span>
          <span className="truncate">{previewLabel}</span>
        </div>
      ) : null}
    </div>
  )
}
