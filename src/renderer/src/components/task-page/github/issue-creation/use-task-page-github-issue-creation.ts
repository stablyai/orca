import type { TaskPageWorkspaceActionsModel } from '../../use-task-page-workspace-actions'
import { useCallback } from 'react'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { useAppStore } from '@/store/index'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type { GitHubWorkItem } from '../../../../../../shared/github/work-items/work-item-types'
import { codeHostErrorText } from '@/lib/source-control/remote/code-host-error-copy'
import { extractIpcErrorMessage } from '@/runtime/errors/ipc-error'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
type TaskPageGitHubIssueCreationInput = Pick<
  TaskPageWorkspaceActionsModel,
  | 'setTaskRefreshNonce'
  | 'setDialogWorkItem'
  | 'openGitHubDetailPage'
  | 'setNewIssueOpen'
  | 'newIssueTitle'
  | 'setNewIssueTitle'
  | 'newIssueBody'
  | 'setNewIssueBody'
  | 'newIssueLabels'
  | 'setNewIssueLabels'
  | 'newIssueAssignees'
  | 'setNewIssueAssignees'
  | 'newIssueSubmitting'
  | 'setNewIssueSubmitting'
  | 'setNewIssueDraft'
  | 'clearNewIssueDraft'
  | 'newIssueTargetRepo'
  | 'newIssueSourceContext'
  | 'newIssueRuntimeTarget'
>

export function useTaskPageGitHubIssueCreation<Model extends TaskPageGitHubIssueCreationInput>(
  model: Model
) {
  const {
    setTaskRefreshNonce,
    setDialogWorkItem,
    openGitHubDetailPage,
    setNewIssueOpen,
    newIssueTitle,
    setNewIssueTitle,
    newIssueBody,
    setNewIssueBody,
    newIssueLabels,
    setNewIssueLabels,
    newIssueAssignees,
    setNewIssueAssignees,
    newIssueSubmitting,
    setNewIssueSubmitting,
    setNewIssueDraft,
    clearNewIssueDraft,
    newIssueTargetRepo,
    newIssueSourceContext,
    newIssueRuntimeTarget
  } = model
  const handleCreateNewIssue = useCallback(async (): Promise<void> => {
    if (!newIssueTargetRepo) {
      return
    }
    const title = newIssueTitle.trim()
    if (!title || newIssueSubmitting) {
      return
    }
    setNewIssueSubmitting(true)
    try {
      const sourceReady = await useAppStore
        .getState()
        .githubSourceCollections.awaitSave(newIssueTargetRepo)
      // Why: the awaited save's own toast already reports its failure; any other unsafe target is this press's.
      if (sourceReady === 'save-failed') {
        return
      }
      if (!sourceReady()) {
        toast.error(translate('auto.components.TaskPage.7437e340b4', 'Failed to create issue.'))
        return
      }
      const request = newIssueRuntimeTarget
        ? callRuntimeRpc<Awaited<ReturnType<typeof window.api.gh.createIssue>>>(
            newIssueRuntimeTarget,
            'github.createIssue',
            {
              repo:
                newIssueSourceContext?.provider === 'github'
                  ? (newIssueSourceContext.repoId ?? newIssueTargetRepo.id)
                  : newIssueTargetRepo.id,
              title,
              body: newIssueBody,
              labels: newIssueLabels,
              assignees: newIssueAssignees.map((assignee) => assignee.login)
            },
            // Why: oversized-body recovery can need two 30s writes after GitHub rejects the initial create.
            {
              timeoutMs: 65_000
            }
          )
        : window.api.gh.createIssue({
            repoPath: newIssueTargetRepo.path,
            repoId: newIssueTargetRepo.id,
            sourceContext: newIssueSourceContext,
            title,
            body: newIssueBody,
            labels: newIssueLabels,
            assignees: newIssueAssignees.map((assignee) => assignee.login)
          })
      const result = await request.catch((error: unknown) => ({
        ok: false as const,
        error: extractIpcErrorMessage(error, '')
      }))
      if (!result.ok) {
        toast.error(
          codeHostErrorText(result) ||
            translate('auto.components.TaskPage.7437e340b4', 'Failed to create issue.')
        )
        return
      }
      const createdIssueToast = translate(
        'auto.components.TaskPage.3f9604efc7',
        'Opened issue #{{value0}}',
        {
          value0: result.number
        }
      )
      const createdIssueToastOptions = {
        action: result.url
          ? {
              label: translate('auto.components.TaskPage.9c57663908', 'View'),
              onClick: () => openAppHttpLink(result.url)
            }
          : undefined
      }
      if (result.bodySaveWarning) {
        toast.warning(createdIssueToast, {
          ...createdIssueToastOptions,
          description: result.bodySaveWarning
        })
      } else {
        toast.success(createdIssueToast, createdIssueToastOptions)
      }
      setNewIssueOpen(false)
      if (result.bodySaveWarning) {
        // Why: keep the unsaved body for recovery but clear the title so reopening can't one-click repeat the create.
        setNewIssueTitle('')
        setNewIssueDraft({
          title: ''
        })
      } else {
        setNewIssueTitle('')
        setNewIssueBody('')
        setNewIssueLabels([])
        setNewIssueAssignees([])
        clearNewIssueDraft()
      }
      setTaskRefreshNonce((current) => current + 1)

      // Open immediately from an optimistic stub, then refine it with the full work-item read.
      const stub: GitHubWorkItem = {
        id: `issue:${String(result.number)}`,
        repoId: newIssueTargetRepo.id,
        type: 'issue',
        number: result.number,
        title,
        state: 'open',
        url: result.url,
        labels: newIssueLabels,
        assignees: newIssueAssignees,
        updatedAt: new Date().toISOString(),
        author: null
      }
      openGitHubDetailPage(stub)
      setDialogWorkItem(stub)
      const stubRepoId = newIssueTargetRepo.id
      const fullIssuePromise = newIssueRuntimeTarget
        ? callRuntimeRpc<Awaited<ReturnType<typeof window.api.gh.workItem>>>(
            newIssueRuntimeTarget,
            'github.workItem',
            {
              repo:
                newIssueSourceContext?.provider === 'github'
                  ? (newIssueSourceContext.repoId ?? newIssueTargetRepo.id)
                  : newIssueTargetRepo.id,
              number: result.number,
              type: 'issue'
            },
            {
              timeoutMs: 30_000
            }
          )
        : window.api.gh.workItem({
            repoPath: newIssueTargetRepo.path,
            repoId: newIssueTargetRepo.id,
            sourceContext: newIssueSourceContext,
            number: result.number,
            type: 'issue',
            wakeWslDistro: true
          })
      void fullIssuePromise
        .then((full) => {
          const state = useAppStore.getState()
          if (
            full &&
            state.taskPageData.openGitHubWorkItem === stub &&
            state.githubTaskDrawerWorkItem === stub
          ) {
            // Why: cast through unknown — spreading the discriminated union loses the discriminant, so { ...full, repoId } won't typecheck.
            const withRepoId = {
              ...full,
              repoId: stubRepoId
            } as unknown as GitHubWorkItem
            setDialogWorkItem(withRepoId)
          }
        })
        .catch(() => {})
    } finally {
      setNewIssueSubmitting(false)
    }
  }, [
    newIssueBody,
    newIssueAssignees,
    newIssueLabels,
    newIssueRuntimeTarget,
    newIssueSourceContext,
    newIssueSubmitting,
    newIssueTargetRepo,
    newIssueTitle,
    openGitHubDetailPage,
    setDialogWorkItem,
    clearNewIssueDraft,
    setNewIssueDraft,
    setNewIssueTitle,
    setTaskRefreshNonce,
    setNewIssueSubmitting,
    setNewIssueOpen,
    setNewIssueBody,
    setNewIssueLabels,
    setNewIssueAssignees
  ])
  const nextModel = model as typeof model & {
    handleCreateNewIssue: typeof handleCreateNewIssue
  }
  nextModel.handleCreateNewIssue = handleCreateNewIssue
  return nextModel
}
export type TaskPageGitHubIssueCreationModel = ReturnType<
  typeof useTaskPageGitHubIssueCreation<TaskPageWorkspaceActionsModel>
>
