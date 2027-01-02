import type { TaskPageGroups } from '../../task-page-groups'
import { useCallback } from 'react'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { callRememberedRuntimeWrite } from '@/runtime/rpc/calls/remembered-runtime-write'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { useAppStore } from '@/store/index'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type { GitHubWorkItem } from '#shared/github/work-items/work-item-types'
import { codeHostErrorText } from '@/lib/source-control/remote/code-host-error-copy'
import { extractIpcErrorMessage } from '@/runtime/errors/ipc-error'
import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import { getTaskPresetQuery } from '#shared/work-items/task-preset-query'
import { addCreatedIssueToSavedList, withCreatedIssueRow } from './created-issue-row'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
export function useTaskPageGitHubIssueCreation(
  groups: Pick<
    TaskPageGroups,
    'githubSearch' | 'githubPages' | 'githubLoad' | 'codeHostDetail' | 'newGitHubIssue'
  >
) {
  const { appliedTaskSearch } = groups.githubSearch
  const { githubPerRepoPageLimit, githubResumeContextKey, githubResumeContextRef, setPages } =
    groups.githubPages
  const { setTaskRefreshNonce } = groups.githubLoad
  const { setDialogWorkItem, openGitHubDetailPage } = groups.codeHostDetail
  const {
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
  } = groups.newGitHubIssue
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
        ? callRememberedRuntimeWrite<RpcResultByMethod['github.createIssue']>(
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

      // Open immediately from an optimistic stub, then refine it with the full work-item read.
      const now = new Date().toISOString()
      const repoHostId = getRepoExecutionHostId(newIssueTargetRepo)
      const stub: GitHubWorkItem = {
        id: `issue:${String(result.number)}`,
        repoId: newIssueTargetRepo.id,
        repoHostId,
        type: 'issue',
        number: result.number,
        title,
        state: 'open',
        url: result.url,
        labels: newIssueLabels,
        assignees: newIssueAssignees,
        updatedAt: now,
        createdAt: now,
        author: null,
        // Why: tops a full page without pushing a row out.
        namedBySearch: true
      }
      const query = appliedTaskSearch.trim()
      // Why: GitHub's search lags a create, so refreshing the plain list now would still miss the issue.
      if (
        query === getTaskPresetQuery('issues') &&
        githubResumeContextRef.current === githubResumeContextKey &&
        addCreatedIssueToSavedList(stub, newIssueTargetRepo, githubPerRepoPageLimit, query)
      ) {
        setPages(([first, ...rest]) => [withCreatedIssueRow(first ?? [], stub), ...rest])
      } else {
        setTaskRefreshNonce((current) => current + 1)
      }
      openGitHubDetailPage(stub)
      setDialogWorkItem(stub)
      const stubRepoId = newIssueTargetRepo.id
      const fullIssuePromise = newIssueRuntimeTarget
        ? callRuntimeRpc(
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
          if (!full) {
            return
          }
          const state = useAppStore.getState()
          state.patchWorkItem(
            stub.id,
            (row) => ({ ...full, ...row, author: full.author }),
            stubRepoId,
            { sourceContext: newIssueSourceContext }
          )
          if (
            state.taskPageData.openGitHubWorkItem === stub &&
            state.githubTaskDrawerWorkItem === stub
          ) {
            const withRepoId: GitHubWorkItem = { ...full, repoId: stubRepoId, repoHostId }
            setDialogWorkItem(withRepoId)
          }
        })
        .catch(() => {})
    } finally {
      setNewIssueSubmitting(false)
    }
  }, [
    appliedTaskSearch,
    githubPerRepoPageLimit,
    githubResumeContextKey,
    githubResumeContextRef,
    setPages,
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
  return { handleCreateNewIssue }
}
