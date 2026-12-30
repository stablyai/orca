import { translate } from '../../i18n/mobile-i18n'
import { triggerError } from '../../platform/haptics/haptics'
import type { ProjectRowEditorsModel } from './use-project-row-editors'
import { useCallback } from 'react'
import type { GitHubProjectRow } from '../mobile-tasks-view-state-types'
import { projectRowType, splitRepositorySlug } from '../item-detail/mobile-tasks-item-mapping'
import {
  githubProjectIssueUpdate,
  githubProjectPullRequestUpdate
} from './mobile-task-project-board-operations'
import { useProjectRowCommentPost } from './use-project-row-comment-post'
import { projectRowTaskItem, useProjectBoardTaskSync } from './use-project-board-task-sync'

export function useMobileTasksProjectItemCommentActions(model: ProjectRowEditorsModel) {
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
  const mutateProjectRowIssueOrPr = useCallback(
    async (row: GitHubProjectRow, updates: { state: 'open' | 'closed' }): Promise<void> => {
      if (!client || projectMutating) {
        return
      }
      const type = projectRowType(row)
      const slug = splitRepositorySlug(row.content.repository)
      if (!type || !slug || !row.content.number) {
        setProjectRowDetailError(
          translate(
            'tasks.projectBoard.itemNotEditableOnMobile',
            'This project item cannot be edited from mobile.'
          )
        )
        return
      }
      const repo = findProjectRowRepo(row, activeGitHubProjectHost)
      const task = projectRowTaskItem(row, repo, type, activeGitHubProjectHost)
      const syncTaskLists = captureProjectBoardTaskSync(task, repo?.id)
      setProjectMutating(true)
      try {
        // Keep host selection on each typed provider send; source checks verify Project calls route to their owning host.
        const updated =
          type === 'issue'
            ? githubProjectIssueUpdate.interpret(
                await githubProjectIssueUpdate.request(
                  client,
                  {
                    owner: slug.owner,
                    repo: slug.repo,
                    host: activeGitHubProjectHost,
                    number: row.content.number,
                    updates
                  },
                  { timeoutMs: 30_000 }
                )
              )
            : githubProjectPullRequestUpdate.interpret(
                await githubProjectPullRequestUpdate.request(
                  client,
                  {
                    owner: slug.owner,
                    repo: slug.repo,
                    host: activeGitHubProjectHost,
                    number: row.content.number,
                    updates
                  },
                  { timeoutMs: 30_000 }
                )
              )
        const result = updated
        if (result.ok === false) {
          throw new Error(
            result.error?.message ??
              translate('tasks.projectBoard.updateGitHubItemFailed', 'Failed to update GitHub item')
          )
        }
        const priorState = row.content.state?.toUpperCase()
        const stateChanged =
          (updates.state === 'closed' && priorState !== 'CLOSED' && priorState !== 'MERGED') ||
          (updates.state === 'open' && priorState === 'CLOSED')
        syncTaskLists(stateChanged ? { removed: task, mutatedItem: task } : { mutatedItem: task })
        setProjectRowItem((current) => {
          if (!current || current.id !== row.id) {
            return current
          }
          return {
            ...current,
            content: {
              ...current.content,
              state: updates.state === 'closed' ? 'CLOSED' : 'OPEN'
            }
          }
        })
        setGithubProjectTable((table) =>
          table
            ? {
                ...table,
                rows: table.rows.map((candidate) =>
                  candidate.id === row.id
                    ? {
                        ...candidate,
                        content: {
                          ...candidate.content,
                          state: updates.state === 'closed' ? 'CLOSED' : 'OPEN'
                        }
                      }
                    : candidate
                )
              }
            : table
        )
      } catch (err) {
        triggerError()
        reportProjectRowError(
          row,
          err instanceof Error
            ? err.message
            : translate('tasks.projectBoard.updateItemFailed', 'Failed to update item')
        )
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

  const post = useProjectRowCommentPost(model)

  return { mutateProjectRowIssueOrPr, ...post }
}
