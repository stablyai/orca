import type { TaskPageGroups } from '../../task-page-groups'
import { cn } from '@/lib/class-names'
import { LIST_TABLE_SPAN_TRACKS_CLASS } from '@/lib/list-interaction/list-table-layout'
import { GITHUB_TASK_HEADER_SURFACE_CLASS } from '../../task-page-source-context'
import { useTranslate } from '@/i18n/use-translate'
import {
  LinearCustomViewTable,
  LinearCollectionNotice
} from '@/components/task-page/linear/projects/linear-project-view-surfaces'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
export function TaskPageLinearCustomViewList({
  groups
}: {
  groups: Pick<TaskPageGroups, 'accountScope' | 'linearCustomViews' | 'linearNavigation'>
}): React.JSX.Element | null {
  const t = useTranslate()
  const { selectedLinearWorkspaceId } = groups.accountScope
  const { linearCustomViewsResult, linearCustomViewsLoading, linearCustomViewsError } =
    groups.linearCustomViews
  const { openLinearCustomViewContext } = groups.linearNavigation
  return (
    <div className="flex min-h-0 max-h-full flex-col overflow-hidden rounded-md rounded-t-none border border-t-0 border-border/50 bg-background shadow-sm">
      <div className="min-h-0 flex-1 overflow-x-auto overflow-y-auto scroll-pt-8 scrollbar-sleek">
        {/* Inside the scroller so the header scrolls sideways with the rows; sticky so it stays on top. */}
        <div
          className={cn(
            'sticky top-0 z-30 grid h-8 items-center gap-3 border-b border-border/50 px-3 text-[11px] font-medium uppercase tracking-[0.08em] text-muted-foreground grid-cols-[minmax(220px,1.5fr)_120px_120px_120px_130px_60px]',
            GITHUB_TASK_HEADER_SURFACE_CLASS,
            LIST_TABLE_SPAN_TRACKS_CLASS
          )}
        >
          <span>{t('auto.components.TaskPage.9c57663908', 'View')}</span>
          <span>{t('auto.components.TaskPage.0aa8525950', 'Model')}</span>
          <span>{t('auto.components.TaskPage.a04fe7ba73', 'Visibility')}</span>
          <span>{t('auto.components.TaskPage.b4e10f096e', 'Owner')}</span>
          <span>{t('auto.components.TaskPage.f362667d55', 'Updated')}</span>
          <span />
        </div>
        {linearCustomViewsError ? (
          <div className="border-b border-border px-4 py-4 text-sm text-destructive">
            {linearCustomViewsError}
          </div>
        ) : null}
        <LinearCustomViewTable
          views={linearCustomViewsResult.items}
          loading={linearCustomViewsLoading}
          hasError={!!linearCustomViewsResult.errors?.length}
          workspaceSelection={selectedLinearWorkspaceId}
          onSelectView={openLinearCustomViewContext}
          onOpenView={(view) => {
            if (view.url) {
              openAppHttpLink(view.url)
            }
          }}
        />
      </div>
      <LinearCollectionNotice
        errors={linearCustomViewsResult.errors}
        hasMore={linearCustomViewsResult.hasMore}
        count={linearCustomViewsResult.items.length}
        kind="views"
      />
    </div>
  )
}
