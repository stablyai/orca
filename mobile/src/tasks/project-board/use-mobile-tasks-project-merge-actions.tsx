import { translate } from '../../i18n/mobile-i18n'
import { triggerError, triggerSuccess } from '../../platform/haptics/haptics'
import type { ProjectRowEditorsModel } from './use-project-row-editors'
import { useCallback } from 'react'
import type { GitHubProjectRow } from '../mobile-tasks-view-state-types'
import type { HostedReviewMergeMethod } from '../mobile-tasks-project-workspace-types'
import { projectRowGitHubRepository } from '../item-detail/mobile-tasks-item-mapping'
import { githubPullRequestMerge } from '../item-detail/mobile-task-item-state-operations'
import { projectRowTaskItem, useProjectBoardTaskSync } from './use-project-board-task-sync'

export function useMobileTasksProjectMergeActions(model: ProjectRowEditorsModel) {
  const {
    activeGitHubProjectHost,
    client,
    findProjectRowRepo,
    projectMutating,
    reportProjectRowError,
    setGithubProjectTable,
    setProjectMutating,
    setProjectRowDetailError,
    setProjectRowItem
  } = model
  const captureProjectBoardTaskSync = useProjectBoardTaskSync(model)
  const mergeProjectGitHubPullRequest = useCallback(
    async (
      row: GitHubProjectRow,
      method: HostedReviewMergeMethod,
      expectedHeadSha: string | undefined
    ): Promise<void> => {
      const repo = findProjectRowRepo(row)
      if (
        !client ||
        projectMutating ||
        row.itemType !== 'PULL_REQUEST' ||
        !repo ||
        !row.content.number ||
        row.content.state === 'CLOSED' ||
        row.content.state === 'MERGED'
      ) {
        return
      }
      const task = projectRowTaskItem(row, repo, 'pr', activeGitHubProjectHost)
      const syncTaskLists = captureProjectBoardTaskSync(task, repo.id)
      setProjectMutating(true)
      setProjectRowDetailError('')
      const mergeFailedCopy = () =>
        translate('tasks.projectBoard.mergePullRequestFailed', 'Failed to merge pull request')
      try {
        const reply = await githubPullRequestMerge.request(
          client,
          {
            repo: `id:${repo.id}`,
            prNumber: row.content.number,
            prRepo: projectRowGitHubRepository(row, activeGitHubProjectHost),
            method,
            expectedHeadSha
          },
          { timeoutMs: 60_000 }
        )
        const result = githubPullRequestMerge.interpret(reply)
        if (result.ok === false) {
          throw new Error(result.error ?? mergeFailedCopy())
        }
        triggerSuccess()
        const queued = result.queued === true
        syncTaskLists(queued ? { mutatedItem: task } : { removed: task, mutatedItem: task })
        if (queued) {
          return
        }
        const markMerged = (candidate: GitHubProjectRow): GitHubProjectRow =>
          candidate.id === row.id
            ? { ...candidate, content: { ...candidate.content, state: 'MERGED' } }
            : candidate
        setProjectRowItem((current) => (current ? markMerged(current) : current))
        setGithubProjectTable((table) =>
          table ? { ...table, rows: table.rows.map(markMerged) } : table
        )
      } catch (err) {
        triggerError()
        reportProjectRowError(row, err instanceof Error ? err.message : mergeFailedCopy())
      } finally {
        setProjectMutating(false)
      }
    },
    [
      activeGitHubProjectHost,
      captureProjectBoardTaskSync,
      client,
      findProjectRowRepo,
      projectMutating
    ]
  )
  return { mergeProjectGitHubPullRequest }
}
