import { ChevronDown, ChevronUp, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import type { MarkdownPreviewFoundation } from '../surface/use-markdown-preview-foundation'
import type { MarkdownPreviewViewport } from '../viewport/use-markdown-preview-viewport'

export function MarkdownPreviewSearchBar({
  searchFailed = false,
  searchPending = false,
  searchTruncated = false,
  foundation,
  viewport
}: {
  searchFailed?: boolean
  searchPending?: boolean
  searchTruncated?: boolean
  foundation: MarkdownPreviewFoundation
  viewport: MarkdownPreviewViewport
}): React.JSX.Element {
  const t = useTranslate()
  const { rootRef, setSearchInputElement, query, setQuery, matchCount, activeMatchIndex } =
    foundation
  const { moveToMatch, closeSearch } = viewport

  return (
    <div className="markdown-preview-search" onKeyDown={(event) => event.stopPropagation()}>
      <div className="markdown-preview-search-field">
        <Input
          ref={setSearchInputElement}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            // IME Enter/Escape confirm or cancel composition; they must not navigate matches or dismiss search.
            if (isImeOwnedKeyboardEvent(event)) {
              return
            }
            if (event.key === 'Enter' && event.shiftKey) {
              event.preventDefault()
              moveToMatch(-1)
              return
            }
            if (event.key === 'Enter') {
              event.preventDefault()
              moveToMatch(1)
              return
            }
            if (event.key === 'Escape') {
              event.preventDefault()
              closeSearch()
              rootRef.current?.focus()
            }
          }}
          placeholder={t('auto.components.editor.MarkdownPreview.517aea303b', 'Find in preview')}
          className="markdown-preview-search-input h-7 !border-0 bg-transparent px-2 shadow-none focus-visible:!border-0 focus-visible:ring-0"
          aria-label={t(
            'auto.components.editor.MarkdownPreview.ec77985138',
            'Find in markdown preview'
          )}
        />
      </div>
      <div className="markdown-preview-search-status">
        {searchFailed
          ? t('editor.markdownPreview.searchFailed', 'Search could not finish. Try again.')
          : searchPending
            ? t('editor.markdownPreview.searching', 'Searching…')
            : query && matchCount === 0
              ? t('auto.components.editor.MarkdownPreview.c5dc92cfe3', 'No results')
              : `${matchCount === 0 ? 0 : activeMatchIndex + 1}/${matchCount}${searchTruncated ? ' +' : ''}`}
      </div>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        onClick={() => moveToMatch(-1)}
        disabled={matchCount === 0}
        title={t('auto.components.editor.MarkdownPreview.1febd97f5c', 'Previous match')}
        aria-label={t('auto.components.editor.MarkdownPreview.1febd97f5c', 'Previous match')}
        className="markdown-preview-search-button"
      >
        <ChevronUp size={14} />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        onClick={() => moveToMatch(1)}
        disabled={matchCount === 0}
        title={t('auto.components.editor.MarkdownPreview.b42c41bd0d', 'Next match')}
        aria-label={t('auto.components.editor.MarkdownPreview.b42c41bd0d', 'Next match')}
        className="markdown-preview-search-button"
      >
        <ChevronDown size={14} />
      </Button>
      <div className="markdown-preview-search-divider" />
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        onClick={closeSearch}
        title={t('auto.components.editor.MarkdownPreview.12052c639c', 'Close search')}
        aria-label={t('auto.components.editor.MarkdownPreview.12052c639c', 'Close search')}
        className="markdown-preview-search-button"
      >
        <X size={14} />
      </Button>
    </div>
  )
}
