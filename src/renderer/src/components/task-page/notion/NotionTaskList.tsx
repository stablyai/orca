import { LoaderCircle, RefreshCw, Search } from 'lucide-react'
import type { NotionTaskListState } from './use-notion-tasks'
import { NotionTaskStatus, notionTaskMetaLine } from './NotionTaskMeta'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { RailPageScroll } from '@/components/rail-page/RailPage'
import { useTranslate } from '@/i18n/use-translate'

export function NotionTaskList({
  list,
  query,
  onQueryChange,
  onOpen,
  onReload,
  onLoadMore
}: {
  list: NotionTaskListState
  query: string
  onQueryChange: (query: string) => void
  onOpen: (pageId: string) => void
  onReload: () => void
  onLoadMore: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="@container flex min-h-0 max-h-full flex-col overflow-hidden bg-background">
      <div className="flex min-h-10 flex-none flex-wrap items-center justify-between gap-3 border-b border-border/50 bg-muted/35 px-(--rail-page-gutter) py-1">
        <div className="flex min-w-0 items-baseline gap-2">
          <span className="truncate text-[11px] font-medium uppercase tracking-[0.12em] text-muted-foreground">
            {list.dataSourceName || t('auto.components.TaskPage.notionTasks', 'Notion tasks')}
          </span>
          <span className="text-2xs text-muted-foreground">{list.tasks.length}</span>
        </div>
        <div className="flex items-center gap-1">
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              onChange={(event) => onQueryChange(event.target.value)}
              maxLength={200}
              placeholder={t('auto.components.TaskPage.notionSearch', 'Search titles')}
              aria-label={t('auto.components.TaskPage.notionSearch', 'Search titles')}
              density="compact"
              inset="leadingIcon"
              className="w-56"
            />
          </div>
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={onReload}
            disabled={list.loading}
            aria-label={t('auto.components.TaskPage.notionRefresh', 'Refresh')}
          >
            <RefreshCw />
          </Button>
        </div>
      </div>
      {list.error ? (
        <div
          role="alert"
          className="flex flex-none items-center justify-between gap-3 border-b border-border/50 px-(--rail-page-gutter) py-2 text-xs text-destructive"
        >
          <span>{list.error}</span>
          <Button variant="outline" size="sm" onClick={onReload}>
            {t('auto.components.TaskPage.notionRetry', 'Retry')}
          </Button>
        </div>
      ) : null}
      <RailPageScroll className="min-h-0 flex-1 overflow-auto scrollbar-sleek">
        {list.loading ? (
          <div className="divide-y divide-border/50" aria-busy="true">
            {[0, 1, 2, 3].map((row) => (
              <div key={row} className="px-(--rail-page-gutter) py-3">
                <div className="h-4 w-2/3 animate-pulse rounded bg-muted/70" />
                <div className="mt-2 h-3 w-1/3 animate-pulse rounded bg-muted/70" />
              </div>
            ))}
          </div>
        ) : list.tasks.length === 0 ? (
          list.error ? null : (
            <p className="px-4 py-10 text-center text-sm text-muted-foreground">
              {t('auto.components.TaskPage.notionEmpty', 'No tasks found')}
            </p>
          )
        ) : (
          <>
            <ul className="divide-y divide-border/50">
              {list.tasks.map((task) => (
                <li key={task.id}>
                  <button
                    type="button"
                    onClick={() => onOpen(task.id)}
                    className="flex w-full items-center gap-3 px-(--rail-page-gutter) py-2 text-left hover:bg-muted/50 focus-visible:bg-muted/50 focus-visible:outline-none"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm text-foreground">{task.title}</span>
                      <span className="block truncate text-2xs text-muted-foreground">
                        {notionTaskMetaLine(task)}
                      </span>
                    </span>
                    <NotionTaskStatus task={task} />
                  </button>
                </li>
              ))}
            </ul>
            {list.nextCursor ? (
              <div className="flex justify-center py-3">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={onLoadMore}
                  disabled={list.loadingMore}
                >
                  {list.loadingMore ? <LoaderCircle className="animate-spin" /> : null}
                  {t('auto.components.TaskPage.notionLoadMore', 'Load more')}
                </Button>
              </div>
            ) : null}
          </>
        )}
      </RailPageScroll>
    </div>
  )
}
