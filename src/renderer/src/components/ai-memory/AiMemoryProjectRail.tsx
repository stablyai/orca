import { useMemo } from 'react'
import { FileText, FolderGit2, Link2, Loader2, Pin, Search, X } from 'lucide-react'
import type {
  AiMemoryLinkedRepoView,
  AiMemoryPageSummary,
  AiMemoryRemoteProject,
  AiMemorySearchResult
} from '../../../../shared/ai-memory/ai-memory-types'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import type { SelectedMemoryScope } from './use-ai-memory-controller'

type AiMemoryProjectRailProps = {
  linkedRepos: AiMemoryLinkedRepoView[]
  remoteProjects: AiMemoryRemoteProject[]
  selectedScope: SelectedMemoryScope | null
  onSelectScope: (scope: SelectedMemoryScope) => void
  onOpenLinkDialog: (repoId?: string) => void
  pages: AiMemoryPageSummary[]
  pagesLoading: boolean
  selectedPagePath: string | null
  onSelectPage: (pagePath: string) => void
  searchQuery: string
  searchResults: AiMemorySearchResult[] | null
  searching: boolean
  onSearchChange: (value: string) => void
  onSearchSubmit: (value: string) => void
  onClearSearch: () => void
}

export function AiMemoryProjectRail({
  linkedRepos,
  remoteProjects,
  selectedScope,
  onSelectScope,
  onOpenLinkDialog,
  pages,
  pagesLoading,
  selectedPagePath,
  onSelectPage,
  searchQuery,
  searchResults,
  searching,
  onSearchChange,
  onSearchSubmit,
  onClearSearch
}: AiMemoryProjectRailProps): React.JSX.Element {
  const t = useTranslate()

  const groupedPages = useMemo(() => {
    const groups = new Map<string, AiMemoryPageSummary[]>()
    for (const page of pages) {
      const bucket = groups.get(page.kind) ?? []
      bucket.push(page)
      groups.set(page.kind, bucket)
    }
    return Array.from(groups.entries()).sort(([a], [b]) => a.localeCompare(b))
  }, [pages])

  const linkedKeys = useMemo(
    () =>
      new Set(
        linkedRepos.filter((r) => r.link).map((r) => `${r.link!.workspace}/${r.link!.project}`)
      ),
    [linkedRepos]
  )

  const unlinkedRemoteProjects = useMemo(
    () => remoteProjects.filter((proj) => !linkedKeys.has(`${proj.workspace}/${proj.project}`)),
    [remoteProjects, linkedKeys]
  )

  return (
    <aside className="flex w-72 shrink-0 flex-col border-r border-border bg-card/30">
      <div className="space-y-2 border-b border-border p-3">
        <div className="flex items-center justify-between">
          <span className="text-2xs font-medium tracking-wide text-muted-foreground uppercase">
            {t('aiMemory.rail.projects', 'Projects')}
          </span>
          <Button type="button" size="xs" variant="ghost" onClick={() => onOpenLinkDialog()}>
            <Link2 className="mr-1 size-3" />
            {t('aiMemory.rail.link', 'Link')}
          </Button>
        </div>

        <div className="scrollbar-sleek max-h-40 space-y-0.5 overflow-y-auto">
          {linkedRepos.map((repo) => {
            const isSelected =
              Boolean(repo.link) &&
              selectedScope?.workspace === repo.link?.workspace &&
              selectedScope?.project === repo.link?.project
            return (
              <button
                key={repo.repoId}
                type="button"
                onClick={() => {
                  if (repo.link) {
                    onSelectScope({
                      workspace: repo.link.workspace,
                      project: repo.link.project,
                      repoId: repo.repoId,
                      label: repo.repoName
                    })
                  } else {
                    onOpenLinkDialog(repo.repoId)
                  }
                }}
                className={cn(
                  'flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors',
                  isSelected
                    ? 'bg-accent text-accent-foreground font-medium'
                    : 'text-foreground/80 hover:bg-muted/60'
                )}
              >
                <span className="flex min-w-0 items-center gap-1.5">
                  <FolderGit2 className="size-3.5 shrink-0 text-muted-foreground" />
                  <span className="truncate">
                    {repo.projectGroupName
                      ? `${repo.projectGroupName} / ${repo.repoName}`
                      : repo.repoName}
                  </span>
                </span>
                {repo.link ? (
                  <span className="shrink-0 font-mono text-3xs text-muted-foreground">
                    {repo.link.project}
                  </span>
                ) : (
                  <Badge variant="outline">{t('aiMemory.rail.unlinked', 'Link')}</Badge>
                )}
              </button>
            )
          })}

          {unlinkedRemoteProjects.map((proj) => {
            const isSelected =
              selectedScope?.workspace === proj.workspace && selectedScope?.project === proj.project
            return (
              <button
                key={`${proj.workspace}/${proj.project}`}
                type="button"
                onClick={() =>
                  onSelectScope({
                    workspace: proj.workspace,
                    project: proj.project,
                    label: proj.project
                  })
                }
                className={cn(
                  'flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors',
                  isSelected
                    ? 'bg-accent text-accent-foreground font-medium'
                    : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground'
                )}
              >
                <span className="truncate font-mono text-2xs">
                  {proj.workspace}/{proj.project}
                </span>
                {typeof proj.pageCount === 'number' ? (
                  <span className="shrink-0 text-3xs text-muted-foreground">{proj.pageCount}</span>
                ) : null}
              </button>
            )
          })}
        </div>
      </div>

      <div className="border-b border-border p-2.5">
        <form
          onSubmit={(event) => {
            event.preventDefault()
            onSearchSubmit(searchQuery)
          }}
          className="flex h-8 items-center gap-1.5 rounded-md border border-input bg-background px-2 focus-within:ring-1 focus-within:ring-ring"
        >
          <Search className="size-3.5 shrink-0 text-muted-foreground" />
          <input
            type="text"
            value={searchQuery}
            onChange={(event) => onSearchChange(event.target.value)}
            placeholder={t('aiMemory.rail.searchPlaceholder', 'Search memory...')}
            className="min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground disabled:opacity-50"
            disabled={!selectedScope}
          />
          {searchQuery ? (
            <button
              type="button"
              aria-label={t('aiMemory.rail.clearSearch', 'Clear search')}
              onClick={onClearSearch}
              className="shrink-0 text-muted-foreground hover:text-foreground"
            >
              <X className="size-3.5" />
            </button>
          ) : null}
        </form>
      </div>

      <div className="scrollbar-sleek min-h-0 flex-1 overflow-y-auto p-2">
        {searching || pagesLoading ? (
          <div className="flex items-center gap-2 px-2 py-4 text-xs text-muted-foreground">
            <Loader2 className="size-3.5 animate-spin" />
            {searching
              ? t('aiMemory.rail.searching', 'Searching...')
              : t('aiMemory.rail.loadingPages', 'Loading pages...')}
          </div>
        ) : searchResults ? (
          <div className="space-y-1">
            <div className="px-2 py-1 text-3xs font-medium text-muted-foreground uppercase">
              {t('aiMemory.rail.searchResults', '{{count}} results', {
                count: searchResults.length
              })}
            </div>
            {searchResults.map((hit) => (
              <button
                key={hit.path}
                type="button"
                onClick={() => onSelectPage(hit.path)}
                className={cn(
                  'flex w-full flex-col gap-0.5 rounded-md px-2 py-1.5 text-left transition-colors',
                  selectedPagePath === hit.path
                    ? 'bg-accent text-accent-foreground'
                    : 'hover:bg-muted/60'
                )}
              >
                <span className="truncate text-xs font-medium">{hit.title}</span>
                <span className="truncate font-mono text-3xs text-muted-foreground">
                  {hit.path}
                </span>
                {hit.snippet ? (
                  <span className="line-clamp-2 text-3xs text-muted-foreground">{hit.snippet}</span>
                ) : null}
              </button>
            ))}
          </div>
        ) : groupedPages.length === 0 ? (
          <div className="px-2 py-4 text-xs text-muted-foreground">
            {selectedScope
              ? t('aiMemory.rail.noPages', 'No pages in this project yet.')
              : t('aiMemory.rail.selectProject', 'Select or link a project to browse memory.')}
          </div>
        ) : (
          <div className="space-y-3">
            {groupedPages.map(([kind, items]) => (
              <div key={kind} className="space-y-0.5">
                <div className="flex items-center justify-between px-2 py-0.5">
                  <span className="font-mono text-3xs font-medium text-muted-foreground uppercase">
                    {kind}
                  </span>
                  <span className="text-3xs text-muted-foreground">{items.length}</span>
                </div>
                {items.map((page) => (
                  <button
                    key={page.path}
                    type="button"
                    onClick={() => onSelectPage(page.path)}
                    className={cn(
                      'flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-xs transition-colors',
                      selectedPagePath === page.path
                        ? 'bg-accent text-accent-foreground font-medium'
                        : 'text-foreground/80 hover:bg-muted/60'
                    )}
                  >
                    <FileText className="size-3 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1 truncate">{page.title}</span>
                    {page.pinned ? <Pin className="size-3 shrink-0 text-muted-foreground" /> : null}
                  </button>
                ))}
              </div>
            ))}
          </div>
        )}
      </div>
    </aside>
  )
}
