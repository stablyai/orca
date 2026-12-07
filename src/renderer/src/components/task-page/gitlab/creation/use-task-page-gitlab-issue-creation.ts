import type { TaskPageJiraSummaryGenerationModel } from '../../jira/creation/use-task-page-jira-summary-generation'
import { useCallback, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { gitLabApiFor } from '@/runtime/repository-gitlab/gitlab-owner-api'
import { extractIpcErrorMessage } from '@/runtime/errors/ipc-error'
import { codeHostErrorText } from '@/lib/source-control/remote/code-host-error-copy'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { getRepoExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { gitLabTaskRepoSelector } from '../use-task-page-gitlab-loading'

type GitLabIssueCreationInput = Pick<
  TaskPageJiraSummaryGenerationModel,
  'selectedRepos' | 'gitlabItems' | 'setGitlabRefreshNonce' | 'openGitLabDetailPage'
>

// Never rejects, so the caller can clear its pending state without try/finally.
function createGitLabIssueForRepo(
  repo: Repo,
  title: string,
  body: string
): Promise<{ ok: true; number: number; url: string } | { ok: false; error: string }> {
  const selector = gitLabTaskRepoSelector(repo)
  return gitLabApiFor(selector)
    .createIssue({ ...selector, title, body })
    .catch((error: unknown) => ({ ok: false as const, error: extractIpcErrorMessage(error, '') }))
}

export function useTaskPageGitLabIssueCreation<Model extends GitLabIssueCreationInput>(
  model: Model
) {
  const { selectedRepos, gitlabItems, setGitlabRefreshNonce, openGitLabDetailPage } = model
  const [newGitLabIssueOpen, setNewGitLabIssueOpen] = useState(false)
  const [newGitLabIssueTitle, setNewGitLabIssueTitle] = useState('')
  const [newGitLabIssueBody, setNewGitLabIssueBody] = useState('')
  const [newGitLabIssueSubmitting, setNewGitLabIssueSubmitting] = useState(false)
  const [newGitLabIssueRepoId, setNewGitLabIssueRepoId] = useState<string | null>(null)

  // Why: mixed selections can include GitHub repos; prefer one that already listed GitLab rows.
  const newGitLabIssueTargetRepo = useMemo(
    () =>
      selectedRepos.find((r) => r.id === newGitLabIssueRepoId) ??
      selectedRepos.find((r) => gitlabItems.some((item) => item.repoId === r.id)) ??
      selectedRepos[0] ??
      null,
    [gitlabItems, newGitLabIssueRepoId, selectedRepos]
  )

  const handleCreateNewGitLabIssue = useCallback(async (): Promise<void> => {
    const repo = newGitLabIssueTargetRepo
    const title = newGitLabIssueTitle.trim()
    if (!repo || !title || newGitLabIssueSubmitting) {
      return
    }
    setNewGitLabIssueSubmitting(true)
    const result = await createGitLabIssueForRepo(repo, title, newGitLabIssueBody)
    setNewGitLabIssueSubmitting(false)
    if (!result.ok) {
      toast.error(
        codeHostErrorText(result) ||
          translate('auto.components.TaskPage.7437e340b4', 'Failed to create issue.')
      )
      return
    }
    toast.success(
      translate('auto.components.TaskPage.3f9604efc7', 'Opened issue #{{value0}}', {
        value0: result.number
      }),
      {
        action: result.url
          ? {
              label: translate('auto.components.TaskPage.9c57663908', 'View'),
              onClick: () => openAppHttpLink(result.url)
            }
          : undefined
      }
    )
    setNewGitLabIssueOpen(false)
    setNewGitLabIssueTitle('')
    setNewGitLabIssueBody('')
    setGitlabRefreshNonce((n) => n + 1)
    // Same id shape as listed rows so the detail view and the refreshed list agree.
    openGitLabDetailPage({
      id: `gitlab-issue-${repo.id}-${result.number}`,
      type: 'issue',
      number: result.number,
      title,
      state: 'opened',
      url: result.url,
      labels: [],
      updatedAt: new Date().toISOString(),
      author: null,
      repoId: repo.id,
      repoHostId: getRepoExecutionHostId(repo)
    })
  }, [
    newGitLabIssueBody,
    newGitLabIssueSubmitting,
    newGitLabIssueTargetRepo,
    newGitLabIssueTitle,
    openGitLabDetailPage,
    setGitlabRefreshNonce
  ])

  return Object.assign(model, {
    newGitLabIssueOpen,
    setNewGitLabIssueOpen,
    newGitLabIssueTitle,
    setNewGitLabIssueTitle,
    newGitLabIssueBody,
    setNewGitLabIssueBody,
    newGitLabIssueSubmitting,
    newGitLabIssueRepoId,
    setNewGitLabIssueRepoId,
    newGitLabIssueTargetRepo,
    handleCreateNewGitLabIssue
  })
}

export type TaskPageGitLabIssueCreationModel = ReturnType<
  typeof useTaskPageGitLabIssueCreation<TaskPageJiraSummaryGenerationModel>
>
