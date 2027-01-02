import type { TaskPageGroups } from '../../task-page-groups'
import { useCallback } from 'react'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { callRememberedRuntimeWrite } from '@/runtime/rpc/calls/remembered-runtime-write'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { useAppStore } from '@/store/index'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type { GitHubWorkItem } from '#shared/github/work-items/work-item-types'
import { taskCreatedIssueMatchesFilter } from '#shared/work-items/task-created-issue-filter-match'
import { buildTaskPageGitHubCreatedIssueStub } from './task-page-github-created-issue'
import { shouldSkipLocalViewerQualifiers } from '../mutations/useTaskPageGitHubWorkItemMutation'
import {
  setTaskPageGitHubPendingCreatedIssue,
  logTaskPageGitHubCreatedIssue
} from '@/store/github/task-records/task-page-github-work-item-mutation-registry'
import { taskPageGitHubItemKey } from '@/store/github/task-records/task-page-github-work-item-mutation-keys'
import { codeHostErrorText } from '@/lib/source-control/remote/code-host-error-copy'
import { extractIpcErrorMessage } from '@/runtime/errors/ipc-error'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { issueFieldsNotAppliedNotice } from './issue-fields-not-applied-notice'

/**
 * GitHub search indexes lag writes, so the post-create force refresh can miss the new issue
 * (#98799). Retain the created row on page one until search returns it, but only when the
 * current filter provably includes it — an unknown qualifier means no insert.
 */
function retainCreatedIssueInList(args: {
  stub: GitHubWorkItem
  selectedRepos: readonly { id: string }[]
  targetRepoId: string
  appliedTaskSearch: string
  identityLogin: string | null
  body: string
  queryKey: string
}): void {
  const record = { repoId: args.stub.repoId, itemId: args.stub.id }
  if (!args.selectedRepos.some((repo) => repo.id === args.targetRepoId)) {
    logTaskPageGitHubCreatedIssue({ ...record, reason: 'created-skip-repo-unselected' })
    return
  }
  const filter = {
    query: args.appliedTaskSearch,
    identityLogin: args.identityLogin,
    body: args.body
  }
  const decision = taskCreatedIssueMatchesFilter({
    ...filter,
    state: args.stub.state,
    title: args.stub.title,
    labels: args.stub.labels,
    assigneeLogins: (args.stub.assignees ?? []).map((assignee) => assignee.login)
  })
  logTaskPageGitHubCreatedIssue({ ...record, reason: decision.reason })
  if (!decision.match) {
    return
  }
  setTaskPageGitHubPendingCreatedIssue({
    itemKey: taskPageGitHubItemKey(args.stub.repoId, args.stub.id),
    repoId: args.stub.repoId,
    itemId: args.stub.id,
    queryKey: args.queryKey,
    item: { ...args.stub, author: args.identityLogin },
    filter,
    createdAt: Date.now()
  })
}

export function useTaskPageGitHubIssueCreation(
  groups: Pick<
    TaskPageGroups,
    | 'githubLoad'
    | 'codeHostDetail'
    | 'newGitHubIssue'
    | 'githubSearch'
    | 'repoScope'
    | 'githubMutations'
  >
) {
  const { setTaskRefreshNonce } = groups.githubLoad
  const { appliedTaskSearch, githubViewerLogin } = groups.githubSearch
  const { selectedRepos } = groups.repoScope
  const { githubWorkItemMutationQueryKey } = groups.githubMutations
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
      const { notApplied } = result
      if (notApplied) {
        toast.warning(createdIssueToast, {
          ...createdIssueToastOptions,
          ...issueFieldsNotAppliedNotice(notApplied, result.bodySaveWarning)
        })
      } else if (result.bodySaveWarning) {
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
      const stub = buildTaskPageGitHubCreatedIssueStub({
        number: result.number,
        repoId: newIssueTargetRepo.id,
        title,
        url: result.url,
        labels: newIssueLabels,
        assignees: newIssueAssignees,
        notApplied
      })
      openGitHubDetailPage(stub)
      setDialogWorkItem(stub)
      retainCreatedIssueInList({
        stub,
        selectedRepos,
        targetRepoId: newIssueTargetRepo.id,
        appliedTaskSearch,
        // Why: search resolves @me and authorship through the account that creates the issue —
        // the repo's bound login when set, else the local default the unscoped viewer read names.
        // Through a runtime/SSH target neither is observable here, so identity stays unknown.
        identityLogin:
          !newIssueRuntimeTarget && !shouldSkipLocalViewerQualifiers(newIssueSourceContext)
            ? (newIssueTargetRepo.ghAccount?.user ?? githubViewerLogin)
            : null,
        // Why: on a body-save warning GitHub never stored the body, so body-derived keyword
        // matches are not provable and only title facts may justify an insert.
        body: result.bodySaveWarning ? '' : newIssueBody,
        queryKey: githubWorkItemMutationQueryKey
      })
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
    appliedTaskSearch,
    clearNewIssueDraft,
    githubViewerLogin,
    githubWorkItemMutationQueryKey,
    newIssueBody,
    newIssueAssignees,
    newIssueLabels,
    newIssueRuntimeTarget,
    newIssueSourceContext,
    newIssueSubmitting,
    newIssueTargetRepo,
    newIssueTitle,
    openGitHubDetailPage,
    selectedRepos,
    setDialogWorkItem,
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
