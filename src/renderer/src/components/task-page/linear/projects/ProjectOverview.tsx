import type { TaskPageGroups } from '../../task-page-groups'
import { appStoreActions } from '@/store/actions'
import { LinearProjectOverview } from '@/components/task-page/linear/projects/linear-project-view-surfaces'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
export function TaskPageLinearProjectOverview({
  groups
}: {
  groups: Pick<TaskPageGroups, 'linearView' | 'linearProject' | 'linearCustomViews'>
}): React.JSX.Element | null {
  const { setLinearMode, setLinearRefreshNonce } = groups.linearView
  const {
    selectedLinearProject,
    setSelectedLinearProject,
    selectedLinearProjectDetail,
    setSelectedLinearProjectDetail,
    linearProjectDetailLoading,
    linearProjectDetailError,
    setLinearProjectTab
  } = groups.linearProject
  const { setSelectedLinearCustomView, linearProjectParentView, setLinearProjectParentView } =
    groups.linearCustomViews
  const { setTaskResumeState } = appStoreActions
  return (
    <div className="flex min-h-0 max-h-full flex-col overflow-hidden rounded-md rounded-t-none border border-t-0 border-border/50 bg-background shadow-sm">
      <LinearProjectOverview
        project={selectedLinearProjectDetail ?? selectedLinearProject}
        loading={linearProjectDetailLoading}
        error={linearProjectDetailError}
        onBack={() => {
          if (linearProjectParentView) {
            setSelectedLinearProject(null)
            setSelectedLinearProjectDetail(null)
            setLinearProjectTab('overview')
            setLinearMode('views')
            setSelectedLinearCustomView(linearProjectParentView)
            setTaskResumeState(
              linearProjectParentView.workspaceId
                ? {
                    linearMode: 'views',
                    linearContext: {
                      kind: 'view',
                      id: linearProjectParentView.id,
                      workspaceId: linearProjectParentView.workspaceId,
                      model: linearProjectParentView.model
                    }
                  }
                : {
                    linearMode: 'views',
                    linearContext: undefined
                  }
            )
            setLinearProjectParentView(null)
            return
          }
          setSelectedLinearProject(null)
          setSelectedLinearProjectDetail(null)
          setLinearProjectParentView(null)
          setLinearProjectTab('overview')
          setTaskResumeState({
            linearContext: undefined
          })
        }}
        onOpenProject={(project) => {
          if (project.url) {
            openAppHttpLink(project.url)
          }
        }}
        onRefresh={() => setLinearRefreshNonce((n) => n + 1)}
        onOpenIssues={() => setLinearProjectTab('issues')}
      />
    </div>
  )
}
