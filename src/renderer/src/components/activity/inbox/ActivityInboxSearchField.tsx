import React from 'react'
import { Search, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'

export function ActivityInboxSearchField({
  inputRef,
  query,
  onQueryChange,
  onEscape
}: {
  inputRef: React.RefObject<HTMLInputElement | null>
  query: string
  onQueryChange: (query: string) => void
  onEscape: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="relative mt-1.5">
      <Search
        className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
        aria-hidden
      />
      <Input
        ref={inputRef}
        type="text"
        density="compact"
        surface="background"
        inset="leadingIcon"
        adornment={query.length > 0 ? 'trailing' : 'none'}
        focusFeedback="border"
        value={query}
        placeholder={t('activityInbox.searchPlaceholder', 'Filter activity…')}
        aria-label={t('activityInbox.search', 'Search activity')}
        onChange={(event) => onQueryChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault()
            onEscape()
          }
        }}
      />
      {query.length > 0 ? (
        <Button
          type="button"
          variant="ghost-muted"
          size="icon-xs"
          className="absolute top-1/2 right-0.5 -translate-y-1/2"
          aria-label={t('activityInbox.clearSearch', 'Clear search')}
          onClick={() => {
            onQueryChange('')
            inputRef.current?.focus()
          }}
        >
          <X className="size-3" />
        </Button>
      ) : null}
    </div>
  )
}
