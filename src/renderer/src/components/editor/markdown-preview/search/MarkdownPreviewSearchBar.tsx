import { CaseSensitive, ChevronDown, ChevronUp, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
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
  foundation: Pick<
    MarkdownPreviewFoundation,
    | 'rootRef'
    | 'setSearchInputElement'
    | 'query'
    | 'setQuery'
    | 'matchCase'
    | 'setMatchCase'
    | 'matchCount'
    | 'activeMatchIndex'
  >
  viewport: Pick<MarkdownPreviewViewport, 'moveToMatch' | 'closeSearch'>
}): React.JSX.Element {
  const t = useTranslate()
  const {
    rootRef,
    setSearchInputElement,
    query,
    setQuery,
    matchCase,
    setMatchCase,
    matchCount,
    activeMatchIndex
  } = foundation
  const matchCaseLabel = t('auto.components.editor.RichMarkdownSearchBar.482b637099', 'Match case')
  const { moveToMatch, closeSearch } = viewport

  return (
    <div className="markdown-preview-search" onKeyDown={(event) => event.stopPropagation()}>
      <div className="markdown-preview-search-field">
        <Input
          ref={setSearchInputElement}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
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
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="muted-field-icon"
              size="icon-xs"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => setMatchCase(!matchCase)}
              aria-label={matchCaseLabel}
              aria-pressed={matchCase}
              className="shrink-0"
            >
              <CaseSensitive className="size-4" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={4}>
            {matchCaseLabel}
          </TooltipContent>
        </Tooltip>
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
