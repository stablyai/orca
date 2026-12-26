import type { TaskPageGroups } from '../task-page-groups'
import { appStoreActions } from '@/store/actions'
import { useCallback } from 'react'
import { toast } from 'sonner'

import { translate } from '@/i18n/i18n'
import type { LinearMode } from '@/components/task-page/task-page-localized-options'
import type {
  LinearCustomViewSummary,
  LinearProjectSummary
} from '../../../../../shared/linear/project-types'

import { LINEAR_ITEM_LIMIT } from '../task-page-source-context'

export function useTaskPageLinearContextActions(
  groups: Pick<
    TaskPageGroups,
    'linearDetail' | 'linearView' | 'linearProject' | 'linearCustomViews'
  >
) {
  const { clearSelectedLinearIssue } = groups.linearDetail
  const { setLinearMode } = groups.linearView
  const {
    setSelectedLinearProject,
    setSelectedLinearProjectDetail,
    setLinearProjectTab,
    setLinearProjectIssuesResult,
    setLinearProjectIssueLimit,
    setLinearProjectIssuePage,
    setLinearProjectIssueLoadingTargetPage
  } = groups.linearProject
  const {
    setLinearCustomViewIssuesResult,
    setSelectedLinearCustomView,
    setLinearProjectParentView,
    setLinearCustomViewIssueLimit,
    setLinearCustomViewIssuePage,
    setLinearCustomViewIssueLoadingTargetPage,
    setLinearCustomViewProjectsResult
  } = groups.linearCustomViews
  const { setTaskResumeState } = appStoreActions
  const selectLinearMode = useCallback(
    (mode: LinearMode) => {
      clearSelectedLinearIssue()
      setSelectedLinearProject(null)
      setSelectedLinearProjectDetail(null)
      setSelectedLinearCustomView(null)
      setLinearProjectParentView(null)
      setLinearProjectIssuesResult({
        items: []
      })
      setLinearProjectIssueLimit(LINEAR_ITEM_LIMIT)
      setLinearProjectIssuePage(0)
      setLinearProjectIssueLoadingTargetPage(null)
      setLinearCustomViewIssuesResult({
        items: []
      })
      setLinearCustomViewIssueLimit(LINEAR_ITEM_LIMIT)
      setLinearCustomViewIssuePage(0)
      setLinearCustomViewIssueLoadingTargetPage(null)
      setLinearCustomViewProjectsResult({
        items: []
      })
      setLinearMode(mode)
      setTaskResumeState({
        linearMode: mode,
        linearContext: undefined
      })
    },
    [
      clearSelectedLinearIssue,
      setLinearCustomViewIssueLimit,
      setLinearCustomViewIssueLoadingTargetPage,
      setLinearCustomViewIssuePage,
      setLinearCustomViewIssuesResult,
      setLinearCustomViewProjectsResult,
      setLinearMode,
      setLinearProjectIssueLimit,
      setLinearProjectIssueLoadingTargetPage,
      setLinearProjectIssuePage,
      setLinearProjectIssuesResult,
      setLinearProjectParentView,
      setSelectedLinearCustomView,
      setSelectedLinearProject,
      setSelectedLinearProjectDetail,
      setTaskResumeState
    ]
  )
  const openLinearProjectContext = useCallback(
    (
      project: LinearProjectSummary,
      options?: {
        parentView?: LinearCustomViewSummary | null
      }
    ) => {
      if (!project.workspaceId) {
        toast.error(
          translate(
            'auto.components.TaskPage.cba2a2b7fb',
            'Linear project is missing workspace context.'
          )
        )
        return
      }
      const parentView = options?.parentView ?? null
      clearSelectedLinearIssue()
      setLinearProjectParentView(parentView)
      if (parentView) {
        setSelectedLinearCustomView(parentView)
      } else {
        setSelectedLinearCustomView(null)
        setLinearCustomViewProjectsResult({
          items: []
        })
      }
      setLinearProjectIssuesResult({
        items: []
      })
      setLinearProjectIssueLimit(LINEAR_ITEM_LIMIT)
      setLinearProjectIssuePage(0)
      setLinearProjectIssueLoadingTargetPage(null)
      setLinearCustomViewIssuesResult({
        items: []
      })
      setLinearCustomViewIssueLimit(LINEAR_ITEM_LIMIT)
      setLinearCustomViewIssuePage(0)
      setLinearCustomViewIssueLoadingTargetPage(null)
      setSelectedLinearProject(project)
      setLinearProjectTab('overview')
      setLinearMode('projects')
      setTaskResumeState({
        linearMode: 'projects',
        linearContext: {
          kind: 'project',
          id: project.id,
          workspaceId: project.workspaceId
        }
      })
    },
    [
      clearSelectedLinearIssue,
      setLinearCustomViewIssueLimit,
      setLinearCustomViewIssueLoadingTargetPage,
      setLinearCustomViewIssuePage,
      setLinearCustomViewIssuesResult,
      setLinearCustomViewProjectsResult,
      setLinearMode,
      setLinearProjectIssueLimit,
      setLinearProjectIssueLoadingTargetPage,
      setLinearProjectIssuePage,
      setLinearProjectIssuesResult,
      setLinearProjectParentView,
      setLinearProjectTab,
      setSelectedLinearCustomView,
      setSelectedLinearProject,
      setTaskResumeState
    ]
  )
  const openLinearCustomViewContext = useCallback(
    (view: LinearCustomViewSummary) => {
      if (!view.workspaceId) {
        toast.error(
          translate(
            'auto.components.TaskPage.669e419d65',
            'Linear view is missing workspace context.'
          )
        )
        return
      }
      clearSelectedLinearIssue()
      setSelectedLinearProject(null)
      setSelectedLinearProjectDetail(null)
      setLinearProjectParentView(null)
      setLinearProjectIssuesResult({
        items: []
      })
      setLinearProjectIssueLimit(LINEAR_ITEM_LIMIT)
      setLinearProjectIssuePage(0)
      setLinearProjectIssueLoadingTargetPage(null)
      setLinearCustomViewIssuesResult({
        items: []
      })
      setLinearCustomViewIssueLimit(LINEAR_ITEM_LIMIT)
      setLinearCustomViewIssuePage(0)
      setLinearCustomViewIssueLoadingTargetPage(null)
      setLinearCustomViewProjectsResult({
        items: []
      })
      setSelectedLinearCustomView(view)
      setLinearMode('views')
      setTaskResumeState({
        linearMode: 'views',
        linearContext: {
          kind: 'view',
          id: view.id,
          workspaceId: view.workspaceId,
          model: view.model
        }
      })
    },
    [
      clearSelectedLinearIssue,
      setLinearCustomViewIssueLimit,
      setLinearCustomViewIssueLoadingTargetPage,
      setLinearCustomViewIssuePage,
      setLinearCustomViewIssuesResult,
      setLinearCustomViewProjectsResult,
      setLinearMode,
      setLinearProjectIssueLimit,
      setLinearProjectIssueLoadingTargetPage,
      setLinearProjectIssuePage,
      setLinearProjectIssuesResult,
      setLinearProjectParentView,
      setSelectedLinearCustomView,
      setSelectedLinearProject,
      setSelectedLinearProjectDetail,
      setTaskResumeState
    ]
  )
  return { selectLinearMode, openLinearProjectContext, openLinearCustomViewContext }
}
