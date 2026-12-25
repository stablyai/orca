import { RailPageScroll } from '@/components/rail-page/RailPage'
import { cn } from '@/lib/class-names'
import { LIST_TABLE_SPAN_TRACKS_CLASS } from '@/lib/list-interaction/list-table-layout'
import type { TaskPageComposerActionsModel } from '../use-task-page-composer-actions'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { ExternalLink } from 'lucide-react'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
type TaskPageGitLabTodoListModel = Pick<
  TaskPageComposerActionsModel,
  | 'eligibleRepos'
  | 'ineligibleFolderGroups'
  | 'gitlabEmptyState'
  | 'gitlabTodos'
  | 'gitlabTodosLoading'
  | 'gitlabTodosError'
> & {
  primaryRepo?: TaskPageComposerActionsModel['primaryRepo'] | null
}

export function TaskPageGitLabTodoList({
  model
}: {
  model: TaskPageGitLabTodoListModel
}): React.JSX.Element | null {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const {
    primaryRepo,
    eligibleRepos,
    ineligibleFolderGroups,
    gitlabEmptyState,
    gitlabTodos,
    gitlabTodosLoading,
    gitlabTodosError
  } = model
  const showFolderOnlyEmptyState =
    !primaryRepo && eligibleRepos.length === 0 && ineligibleFolderGroups.length > 0
  return (
    <div className="flex min-h-0 max-h-full flex-col overflow-hidden bg-background">
      <RailPageScroll className="min-h-0 flex-initial overflow-y-auto scroll-pt-8 scrollbar-sleek">
        {/* Inside the scroller so the header scrolls sideways with the rows; sticky so it stays on top. */}
        <div
          className={cn(
            'sticky top-0 z-30 grid grid-cols-[110px_minmax(0,3fr)_minmax(120px,1.2fr)_110px_50px] gap-3 border-b border-border/50 bg-background rail-page-row-gutter py-2 text-[10px] font-medium uppercase tracking-[0.16em] text-muted-foreground',
            LIST_TABLE_SPAN_TRACKS_CLASS
          )}
        >
          <span>{t('auto.components.TaskPage.8396825a14', 'Action')}</span>
          <span>{t('auto.components.TaskPage.16cba35bee', 'Title')}</span>
          <span>{t('auto.components.TaskPage.00022ec0ba', 'Project')}</span>
          <span>{t('auto.components.TaskPage.f362667d55', 'Updated')}</span>
          <span />
        </div>
        {gitlabTodosError ? (
          <div className="border-b border-border px-4 py-4 text-sm text-destructive wrap-anywhere">
            {gitlabTodosError}
          </div>
        ) : null}
        {gitlabTodosLoading && gitlabTodos.length === 0 ? (
          <div className="divide-y divide-border/50">
            {Array.from({
              length: 12
            }).map((_, i) => (
              <div
                key={i}
                className={cn(
                  'grid gap-3 rail-page-row-gutter py-2 grid-cols-[110px_minmax(0,3fr)_minmax(120px,1.2fr)_110px_50px]',
                  LIST_TABLE_SPAN_TRACKS_CLASS
                )}
              >
                <div className="h-4 w-20 animate-pulse rounded bg-muted/70" />
                <div>
                  <div className="h-4 w-3/5 animate-pulse rounded bg-muted/70" />
                </div>
                <div className="h-3 w-24 animate-pulse rounded bg-muted/60" />
                <div className="h-3 w-20 animate-pulse rounded bg-muted/60" />
                <div />
              </div>
            ))}
          </div>
        ) : null}
        {!gitlabTodosLoading && !gitlabTodosError && gitlabTodos.length === 0 ? (
          showFolderOnlyEmptyState ? (
            <div className="px-4 py-12 text-center">
              <p className="text-base font-medium text-foreground">{gitlabEmptyState.title}</p>
              <p className="mt-2 text-sm text-muted-foreground">{gitlabEmptyState.description}</p>
            </div>
          ) : (
            <div className="px-4 py-12 text-center text-sm text-muted-foreground">
              {primaryRepo
                ? t(
                    'auto.components.TaskPage.d591aac6ae',
                    'No pending todos. You’re all caught up!'
                  )
                : t(
                    'auto.components.TaskPage.03da966159',
                    'Select a project so we can authenticate to GitLab.'
                  )}
            </div>
          )
        ) : null}
        <div className="divide-y divide-border/50">
          {gitlabTodos.map((todo) => (
            <div
              role="button"
              tabIndex={0}
              key={todo.id}
              onClick={(event) => openAppHttpLink(todo.targetUrl, { event })}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault()
                  openAppHttpLink(todo.targetUrl)
                }
              }}
              className={cn(
                'grid cursor-pointer gap-3 rail-page-row-gutter py-2 text-left grid-cols-[110px_minmax(0,3fr)_minmax(120px,1.2fr)_110px_50px] hover:bg-muted/50',
                LIST_TABLE_SPAN_TRACKS_CLASS
              )}
              title={
                todo.targetType === 'MergeRequest'
                  ? t('auto.components.TaskPage.a0544fb653', 'MR !{{value0}}', {
                      value0: todo.targetIid ?? ''
                    })
                  : todo.targetType === 'Issue'
                    ? t('auto.components.TaskPage.e9b6955dcd', 'Issue #{{value0}}', {
                        value0: todo.targetIid ?? ''
                      })
                    : todo.targetType
              }
            >
              <span className="text-xs text-muted-foreground">
                {/* Why: GitLab action_name is snake_case (review_requested); swap _ for space so the row reads like a sentence. */}
                {todo.actionName.replace(/_/g, ' ')}
              </span>
              <span className="min-w-0 truncate text-sm">{todo.targetTitle}</span>
              <span className="min-w-0 truncate font-mono text-[11px] text-muted-foreground">
                {todo.projectPath}
              </span>
              <span className="text-xs text-muted-foreground">
                {todo.updatedAt ? new Date(todo.updatedAt).toLocaleDateString(intlLocale) : ''}
              </span>
              <span className="flex justify-end">
                <ExternalLink className="size-3.5 text-muted-foreground" />
              </span>
            </div>
          ))}
        </div>
      </RailPageScroll>
    </div>
  )
}
