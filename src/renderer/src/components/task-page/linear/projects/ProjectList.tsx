import type { TaskPageGroups } from '../../task-page-groups'
import { cn } from '@/lib/class-names'
import { LIST_TABLE_SPAN_TRACKS_CLASS } from '@/lib/list-interaction/list-table-layout'
import { GITHUB_TASK_HEADER_SURFACE_CLASS } from '../../task-page-source-context'
import { useTranslate } from '@/i18n/use-translate'
import {
  LinearProjectTable,
  LinearCollectionNotice
} from '@/components/task-page/linear/projects/linear-project-view-surfaces'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
export function TaskPageLinearProjectList({
  groups
}: {
  groups: Pick<
    TaskPageGroups,
    'accountScope' | 'linearProjectList' | 'linearProject' | 'linearNavigation'
  >
}): React.JSX.Element | null {
  const t = useTranslate()
  const { selectedLinearWorkspaceId } = groups.accountScope
  const { linearProjectsResult, linearProjectsLoading, linearProjectsError } =
    groups.linearProjectList
  const { setLinearProjectTab } = groups.linearProject
  const { openLinearProjectContext } = groups.linearNavigation
  return (
    <div className="flex min-h-0 max-h-full flex-col overflow-hidden rounded-md rounded-t-none border border-t-0 border-border/50 bg-background shadow-sm">
      <div className="min-h-0 flex-1 overflow-x-auto overflow-y-auto scroll-pt-8 scrollbar-sleek">
        {/* Inside the scroller so the header scrolls sideways with the rows; sticky so it stays on top. */}
        <div
          className={cn(
            'sticky top-0 z-30 grid h-8 items-center gap-3 border-b border-border/50 px-3 text-[11px] font-medium uppercase tracking-[0.08em] text-muted-foreground grid-cols-[minmax(180px,1.5fr)_110px_100px_90px_120px_110px_80px_70px]',
            GITHUB_TASK_HEADER_SURFACE_CLASS,
            LIST_TABLE_SPAN_TRACKS_CLASS
          )}
        >
          <span>{t('auto.components.TaskPage.00022ec0ba', 'Project')}</span>
          <span>{t('auto.components.TaskPage.154b0fa623', 'Status')}</span>
          <span>{t('auto.components.TaskPage.8a07f21e76', 'Health')}</span>
          <span>{t('auto.components.TaskPage.c8d5bec5f7', 'Priority')}</span>
          <span>{t('auto.components.TaskPage.34da8ac06c', 'Lead')}</span>
          <span>{t('auto.components.TaskPage.7da41c9225', 'Target')}</span>
          <span>{t('auto.components.TaskPage.dfc0c79bd8', 'Issues')}</span>
          <span />
        </div>
        {linearProjectsError ? (
          <div className="border-b border-border px-4 py-4 text-sm text-destructive">
            {linearProjectsError}
          </div>
        ) : null}
        <LinearProjectTable
          projects={linearProjectsResult.items}
          loading={linearProjectsLoading}
          hasError={!!linearProjectsResult.errors?.length}
          workspaceSelection={selectedLinearWorkspaceId}
          onSelectProject={openLinearProjectContext}
          onOpenProject={(project) => {
            if (project.url) {
              openAppHttpLink(project.url)
            }
          }}
          onUseProjectIssues={(project) => {
            openLinearProjectContext(project)
            setLinearProjectTab('issues')
          }}
        />
      </div>
      <LinearCollectionNotice
        errors={linearProjectsResult.errors}
        hasMore={linearProjectsResult.hasMore}
        count={linearProjectsResult.items.length}
        kind="projects"
      />
    </div>
  )
}
