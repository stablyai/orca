import type { TaskPageGroups } from '../../task-page-groups'
import { appStoreActions } from '@/store/actions'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { ChevronLeft, ExternalLink } from 'lucide-react'
import {
  LinearProjectTable,
  LinearCollectionNotice
} from '@/components/task-page/linear/projects/linear-project-view-surfaces'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
export function TaskPageLinearCustomViewProjects({
  groups
}: {
  groups: Pick<
    TaskPageGroups,
    'accountScope' | 'linearProject' | 'linearCustomViews' | 'linearNavigation'
  >
}): React.JSX.Element | null {
  const t = useTranslate()
  const { selectedLinearWorkspaceId } = groups.accountScope
  const { setLinearProjectTab } = groups.linearProject
  const {
    selectedLinearCustomView,
    setSelectedLinearCustomView,
    setLinearProjectParentView,
    linearCustomViewProjectsResult,
    linearCustomViewContentsLoading,
    linearCustomViewContentsError
  } = groups.linearCustomViews
  const { openLinearProjectContext } = groups.linearNavigation
  const { setTaskResumeState } = appStoreActions
  return (
    <div className="flex min-h-0 max-h-full flex-col overflow-hidden rounded-md rounded-t-none border border-t-0 border-border/50 bg-background shadow-sm">
      <div className="flex h-10 flex-none items-center justify-between gap-3 border-b border-border/50 bg-muted/35 px-3">
        <div className="flex min-w-0 items-center gap-2">
          <Button
            variant="ghost"
            size="icon-xs"
            onClick={() => {
              setSelectedLinearCustomView(null)
              setLinearProjectParentView(null)
              setTaskResumeState({
                linearContext: undefined
              })
            }}
            aria-label={t('auto.components.TaskPage.bc06ed0fb0', 'Back to views')}
          >
            <ChevronLeft className="size-3.5" />
          </Button>
          <div className="min-w-0">
            <div className="truncate text-[13px] font-medium text-foreground">
              {selectedLinearCustomView!.name}
            </div>
            <div className="truncate text-[11px] text-muted-foreground">
              {t('auto.components.TaskPage.733b8f2421', 'Linear / Views')}
            </div>
          </div>
        </div>
        {selectedLinearCustomView!.url ? (
          <Button
            variant="outline"
            size="xs"
            onClick={(event) => openAppHttpLink(selectedLinearCustomView!.url!, { event })}
            className="gap-1 border-border/50 bg-background/70"
          >
            <ExternalLink className="size-3.5" />
            {t('auto.components.TaskPage.8675cd6188', 'Linear')}
          </Button>
        ) : null}
      </div>
      <div className="min-h-0 flex-1 overflow-x-auto overflow-y-auto scrollbar-sleek">
        {linearCustomViewContentsError ? (
          <div className="border-b border-border px-4 py-4 text-sm text-destructive">
            {linearCustomViewContentsError}
          </div>
        ) : null}
        <LinearProjectTable
          projects={linearCustomViewProjectsResult.items}
          loading={linearCustomViewContentsLoading}
          hasError={!!linearCustomViewProjectsResult.errors?.length}
          workspaceSelection={selectedLinearWorkspaceId}
          onSelectProject={(project) =>
            openLinearProjectContext(project, {
              parentView: selectedLinearCustomView
            })
          }
          onOpenProject={(project) => {
            if (project.url) {
              openAppHttpLink(project.url)
            }
          }}
          onUseProjectIssues={(project) => {
            openLinearProjectContext(project, {
              parentView: selectedLinearCustomView
            })
            setLinearProjectTab('issues')
          }}
        />
      </div>
      <LinearCollectionNotice
        errors={linearCustomViewProjectsResult.errors}
        hasMore={linearCustomViewProjectsResult.hasMore}
        count={linearCustomViewProjectsResult.items.length}
        kind="projects"
      />
    </div>
  )
}
