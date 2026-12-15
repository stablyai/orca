import { Plus, SearchX } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'

/** A search with no results: start a blank bot or clear the search. */
export function BotTemplatesEmpty({
  query,
  onBlank,
  onClear
}: {
  query: string
  onBlank: () => void
  onClear: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const trimmed = query.trim()
  return (
    <div className="flex min-h-full flex-col items-center justify-center gap-2 px-4 py-6 text-center">
      <SearchX aria-hidden className="mb-1 size-7 text-muted-foreground" />
      <p
        role="status"
        className="line-clamp-3 max-w-sm text-sm font-medium text-balance [overflow-wrap:anywhere]"
      >
        {t('bots.templates.noMatch', 'No templates match “{{query}}”', { query: trimmed })}
      </p>
      <p className="max-w-xs text-xs text-balance text-muted-foreground">
        {t('bots.templates.useSearch', 'Start with your search in the Identity field.')}
      </p>
      <div className="mt-2 flex flex-wrap justify-center gap-2">
        <Button size="sm" variant="outline" onClick={onClear}>
          {t('bots.templates.clearSearch', 'Clear search')}
        </Button>
        <Button
          size="sm"
          aria-label={t('bots.templates.blankFor', 'Blank bot for “{{query}}”', { query: trimmed })}
          onClick={onBlank}
        >
          <Plus aria-hidden />
          {t('bots.templates.blank', 'Blank bot')}
        </Button>
      </div>
    </div>
  )
}
