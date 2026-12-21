import React from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import {
  LIBRARY_KIND_ORDER,
  filterLibraryItems,
  sourceLabel,
  type LibraryItem,
  type LibraryKind,
  type LibraryScope
} from './library-model'

const KIND_LABEL: Record<LibraryKind, [string, string]> = {
  knowledge: ['app.libraryPage.kind.knowledge', 'Knowledge'],
  skill: ['app.libraryPage.kind.skill', 'Skills'],
  agent: ['app.libraryPage.kind.agent', 'Agents'],
  rule: ['app.libraryPage.kind.rule', 'Rules'],
  learning: ['app.libraryPage.kind.learning', 'Learnings']
}

export function LibraryView({
  items,
  initialKind = 'knowledge',
  initialQuery = '',
  initialSelectedId
}: {
  items: readonly LibraryItem[]
  initialKind?: LibraryKind
  initialQuery?: string
  initialSelectedId?: string
}): React.JSX.Element {
  const t = useTranslate()
  const [kind, setKind] = React.useState<LibraryKind>(initialKind)
  const [scope, setScope] = React.useState<LibraryScope>('all')
  const [query, setQuery] = React.useState(initialQuery)
  const [selectedId, setSelectedId] = React.useState<string | undefined>(initialSelectedId)
  const visible = filterLibraryItems(items, { kind, scope, query })
  const selected = visible.find((item) => item.id === selectedId) ?? visible[0]
  const scopes: [LibraryScope, string][] = [
    ['all', t('app.libraryPage.scope.all', 'All')],
    ['org', t('app.libraryPage.scope.org', 'Org-wide')],
    ['repo', t('app.libraryPage.scope.repo', 'Per repo')]
  ]
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-border/60 px-4 py-2">
        <div role="tablist" className="flex items-center gap-1">
          {LIBRARY_KIND_ORDER.map((entry) => (
            <button
              key={entry}
              type="button"
              role="tab"
              aria-selected={entry === kind}
              onClick={() => setKind(entry)}
              className={cn(
                'h-7 rounded-md px-2.5 text-xs transition',
                entry === kind
                  ? 'bg-muted font-medium text-foreground'
                  : 'text-muted-foreground hover:bg-muted/50 hover:text-foreground'
              )}
            >
              {t(KIND_LABEL[entry][0], KIND_LABEL[entry][1])}
            </button>
          ))}
        </div>
        <div className="ml-auto flex items-center gap-2">
          <div className="flex items-center gap-1">
            {scopes.map(([id, label]) => (
              <button
                key={id}
                type="button"
                aria-pressed={id === scope}
                onClick={() => setScope(id)}
                className={cn(
                  'h-6 rounded-full border px-2 text-[11px] transition',
                  id === scope
                    ? 'border-border bg-muted/50 text-foreground'
                    : 'border-border/60 text-muted-foreground hover:text-foreground'
                )}
              >
                {label}
              </button>
            ))}
          </div>
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t('app.libraryPage.search', 'Search the library')}
            aria-label={t('app.libraryPage.search', 'Search the library')}
            className="h-7 w-52 rounded-md border border-border/60 bg-background px-2 text-xs outline-none focus-visible:border-ring"
          />
        </div>
      </div>
      {visible.length === 0 ? (
        <div className="flex flex-1 items-center justify-center px-6 text-sm text-muted-foreground">
          {t('app.libraryPage.empty', 'Nothing indexed here yet.')}
        </div>
      ) : (
        <div className="flex min-h-0 flex-1">
          <ul className="w-72 shrink-0 scrollbar-sleek overflow-y-auto border-r border-border/60 p-2">
            {visible.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  onClick={() => setSelectedId(item.id)}
                  className={cn(
                    'flex w-full flex-col gap-0.5 rounded-md px-2.5 py-2 text-left transition',
                    item.id === selected?.id ? 'bg-muted' : 'hover:bg-muted/50'
                  )}
                >
                  <span className="truncate text-sm font-medium text-foreground">{item.title}</span>
                  <span className="line-clamp-2 text-xs text-muted-foreground">{item.summary}</span>
                  <span className="text-[11px] text-muted-foreground">
                    {sourceLabel(item.source)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {selected ? (
            <article className="min-w-0 flex-1 scrollbar-sleek overflow-y-auto p-5">
              <h2 className="text-lg font-semibold text-foreground">{selected.title}</h2>
              <p className="mt-1 text-xs text-muted-foreground">
                {sourceLabel(selected.source)} · {selected.path}
              </p>
              <pre className="mt-4 whitespace-pre-wrap text-sm text-foreground">
                {selected.body}
              </pre>
            </article>
          ) : null}
        </div>
      )}
    </div>
  )
}
