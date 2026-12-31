import {
  Loader2,
  CaseSensitive,
  ChevronDown,
  ChevronUp,
  Regex,
  TextSelect,
  WholeWord,
  X,
  type LucideIcon
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import type { SearchQuery, SearchSelection } from './diff-search-types'
import type { SearchResults } from './use-diff-search'

function Control({
  label,
  icon: Icon,
  run,
  pressed,
  disabled
}: {
  label: string
  icon: LucideIcon
  run: () => void
  pressed?: boolean
  disabled?: boolean
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant={pressed === undefined ? 'ghost' : 'choice-toggle-quiet'}
          size="icon-xs"
          aria-label={label}
          aria-pressed={pressed}
          disabled={disabled}
          onMouseDown={(e) => e.preventDefault()}
          onClick={run}
        >
          <Icon className="size-4" />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}

export function DiffSearchBar({
  input,
  query,
  selection,
  results,
  current,
  invalid,
  expired,
  change,
  move,
  visit,
  close
}: {
  input: React.RefObject<HTMLTextAreaElement | null>
  query: SearchQuery
  selection?: SearchSelection
  results?: SearchResults
  current?: number
  invalid: boolean
  expired: boolean
  change: (query: SearchQuery) => void
  move: (offset: number) => void
  visit: (key: string) => void
  close: () => void
}) {
  const t = useTranslate()
  const label = t('combinedDiff.find', 'Find in changes')
  const error = invalid
    ? t('combinedDiff.regexError', 'Invalid regular expression')
    : expired
      ? t('combinedDiff.expired', 'Selection changed')
      : null
  const failed = results?.failed ?? []
  const limited = results?.limited ?? []
  const partial = !!(failed.length || limited.length)
  const progress = results && (partial || results.pending > 0)
  return (
    <div
      data-combined-diff-search=""
      className="flex shrink-0 flex-wrap items-center justify-end gap-1 border-b bg-background px-3 py-1.5 text-xs text-foreground"
    >
      <Textarea
        ref={input}
        value={query.text}
        rows={1}
        wrap="off"
        spellCheck={false}
        density="compact"
        placeholder={label}
        aria-label={label}
        aria-invalid={!!error}
        className="h-8 min-h-0 min-w-24 max-w-sm flex-1 resize-none overflow-x-hidden"
        onChange={(e) => change({ ...query, text: e.target.value })}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !isImeOwnedKeyboardEvent(e)) {
            e.preventDefault()
            e.stopPropagation()
            move(e.shiftKey ? -1 : 1)
          }
        }}
      />
      <div className="flex items-center gap-0.5 text-muted-foreground">
        <Control
          label={t('auto.components.editor.RichMarkdownSearchBar.482b637099', 'Match case')}
          icon={CaseSensitive}
          pressed={query.matchCase}
          run={() => change({ ...query, matchCase: !query.matchCase })}
        />
        <Control
          label={t('auto.components.editor.RichMarkdownSearchBar.68d090241d', 'Match whole word')}
          icon={WholeWord}
          pressed={query.wholeWord}
          run={() => change({ ...query, wholeWord: !query.wholeWord })}
        />
        <Control
          label={t('combinedDiff.regex', 'Use regular expression')}
          icon={Regex}
          pressed={query.regex}
          run={() => change({ ...query, regex: !query.regex })}
        />
        <Control
          label={t('combinedDiff.selection', 'Find in selection')}
          icon={TextSelect}
          disabled={!selection && !query.selection}
          pressed={!!query.selection}
          run={() => change({ ...query, selection: query.selection ? undefined : selection })}
        />
      </div>
      <div
        role="status"
        className="flex flex-wrap items-center gap-2 px-1 text-muted-foreground tabular-nums"
      >
        {error ? (
          <span className="text-destructive">{error}</span>
        ) : (
          query.text &&
          (!results ? (
            t('combinedDiff.searching', 'Searching…')
          ) : !results.count && !progress ? (
            t('auto.components.editor.RichMarkdownSearchBar.a86958d508', 'No results')
          ) : (
            <span>
              {current === undefined ? 0 : current + 1} / {results.count}
            </span>
          ))
        )}
        {progress && (
          <span>
            {results.pending > 0 && (
              <Loader2
                aria-label={t('combinedDiff.searching', 'Searching…')}
                className="mr-1 inline size-3 animate-spin motion-reduce:animate-none"
              />
            )}
            {t('combinedDiff.checked', '{{done}}/{{total}} checked', {
              done: results.total - results.pending - failed.length - limited.length,
              total: results.total
            })}
          </span>
        )}
        {partial && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="xs">
                {failed.length > 0 &&
                  t('combinedDiff.failed', '{{count}} failed', { count: failed.length })}
                {failed.length > 0 && limited.length > 0 && ' · '}
                {limited.length > 0 &&
                  t('combinedDiff.limited', '{{count}} size restricted', { count: limited.length })}
                <ChevronDown className="size-3" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent className="max-h-64 max-w-sm" align="end">
              {[...failed, ...limited].map((key, index) => (
                <DropdownMenuItem key={key} onSelect={() => visit(key)}>
                  <span className="truncate font-mono text-xs">{key}</span>
                  <span className="ml-auto text-2xs text-muted-foreground">
                    {index < failed.length
                      ? t('combinedDiff.readFailed', 'Search failed')
                      : t('combinedDiff.restricted', 'Size restricted')}
                  </span>
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
      <div className="flex items-center gap-0.5">
        <Control
          label={t('auto.components.editor.RichMarkdownSearchBar.32ae8d7d57', 'Previous match')}
          icon={ChevronUp}
          disabled={!results?.count}
          run={() => move(-1)}
        />
        <Control
          label={t('auto.components.editor.RichMarkdownSearchBar.f7bcecbe26', 'Next match')}
          icon={ChevronDown}
          disabled={!results?.count}
          run={() => move(1)}
        />
        <Control
          label={t('auto.components.editor.RichMarkdownSearchBar.de68b75bde', 'Close search')}
          icon={X}
          run={close}
        />
      </div>
    </div>
  )
}
