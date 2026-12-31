import { useRef } from 'react'
import { Search, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'

export function WorkerSearchField({
  query,
  onQueryChange,
  onOpenFirst
}: {
  query: string
  onQueryChange: (query: string) => void
  /** Enter opens the first match. */
  onOpenFirst: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const inputRef = useRef<HTMLInputElement>(null)
  const label = t('bots.activity.searchWorkers', 'Search workers')
  return (
    <div className="relative shrink-0 px-2 pt-3">
      <Search className="pointer-events-none absolute bottom-2 left-[18px] size-3.5 text-muted-foreground" />
      <Input
        ref={inputRef}
        type="search"
        variant="sidebarSearch"
        density="compact"
        focusFeedback="border"
        inset="leadingIcon"
        adornment={query ? 'trailing' : 'none'}
        className="[&::-webkit-search-cancel-button]:hidden"
        value={query}
        aria-label={label}
        placeholder={label}
        onChange={(event) => onQueryChange(event.target.value)}
        onKeyDown={(event) => {
          if (!query || isImeOwnedKeyboardEvent(event.nativeEvent)) {
            return
          }
          if (event.key === 'Enter') {
            event.preventDefault()
            onOpenFirst()
          } else if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            onQueryChange('')
          }
        }}
      />
      {query ? (
        <Button
          type="button"
          variant="muted-field-icon"
          size="icon-xs"
          aria-label={t('bots.search.clear', 'Clear search')}
          className="absolute right-2.5 bottom-0.5 size-6"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            onQueryChange('')
            inputRef.current?.focus({ preventScroll: true })
          }}
        >
          <X className="size-3.5" />
        </Button>
      ) : null}
    </div>
  )
}
