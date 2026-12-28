import { translate } from '../../i18n/mobile-i18n'
import { triggerError } from '../../platform/haptics/haptics'
import type { ProjectRowEditorsModel } from './use-project-row-editors'
import { useCallback } from 'react'
import type { DetailComment } from '../mobile-tasks-provider-detail-types'
import type { GitHubProjectRow } from '../mobile-tasks-view-state-types'
import { projectRowType, splitRepositorySlug } from '../item-detail/mobile-tasks-item-mapping'
import {
  githubProjectCommentUpdate,
  githubProjectCommentWrite,
  githubProjectIssueUpdate,
  githubProjectPullRequestUpdate
} from './mobile-task-project-board-operations'
import { projectRowTaskItem, useProjectBoardTaskSync } from './use-project-board-task-sync'

export function useMobileTasksProjectItemCommentActions(model: ProjectRowEditorsModel) {
  const {
    activeGitHubProjectHost,
    client,
    findProjectRowRepo,
    isProjectRowOpen,
    patchOpenProjectRowDetail,
    projectCommentDraft,
    projectEditingCommentDraft,
    projectMutating,
    reportProjectRowError,
    setGithubProjectTable,
    setProjectCommentDraft,
    setProjectEditingCommentDraft,
    setProjectEditingCommentId,
    setProjectMutating,
    setProjectRowDetailError,
    setProjectRowItem
  } = model
  const captureProjectBoardTaskSync = useProjectBoardTaskSync(model)
  const mutateProjectRowIssueOrPr = useCallback(
    async (
      row: GitHubProjectRow,
      updates: { title?: string; body?: string; state?: 'open' | 'closed' }
    ): Promise<void> => {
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
      const syncTaskLists = captureProjectBoardTaskSync()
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
        const task = projectRowTaskItem(
          row,
          findProjectRowRepo(row, activeGitHubProjectHost),
          type,
          activeGitHubProjectHost
        )
        syncTaskLists(stateChanged ? { removed: task, mutatedItem: task } : { mutatedItem: task })
        setProjectRowItem((current) => {
          if (!current || current.id !== row.id) {
            return current
          }
          return {
            ...current,
            content: {
              ...current.content,
              ...(updates.title !== undefined ? { title: updates.title } : {}),
              ...(updates.body !== undefined ? { body: updates.body } : {}),
              ...(updates.state !== undefined
                ? { state: updates.state === 'closed' ? 'CLOSED' : 'OPEN' }
                : {})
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
                          ...(updates.title !== undefined ? { title: updates.title } : {}),
                          ...(updates.body !== undefined ? { body: updates.body } : {}),
                          ...(updates.state !== undefined
                            ? { state: updates.state === 'closed' ? 'CLOSED' : 'OPEN' }
                            : {})
                        }
                      }
                    : candidate
                )
              }
            : table
        )
        if (updates.body !== undefined) {
          patchOpenProjectRowDetail(row, (detail) => ({ ...detail, body: updates.body ?? '' }))
        }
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

  const addProjectRowComment = useCallback(
    async (row: GitHubProjectRow): Promise<void> => {
      if (!client || projectMutating) {
        return
      }
      const slug = splitRepositorySlug(row.content.repository)
      const body = projectCommentDraft.trim()
      if (!slug || !row.content.number || !body) {
        return
      }
      setProjectMutating(true)
      setProjectRowDetailError('')
      try {
        const reply = await githubProjectCommentWrite.request(
          client,
          {
            owner: slug.owner,
            repo: slug.repo,
            host: activeGitHubProjectHost,
            number: row.content.number,
            body
          },
          { timeoutMs: 30_000 }
        )
        const result = githubProjectCommentWrite.interpret(reply)
        if (!result.ok) {
          throw new Error(
            result.error?.message ??
              translate('tasks.itemActions.addCommentFailed', 'Failed to add comment')
          )
        }
        setProjectCommentDraft('')
        if (result.comment) {
          patchOpenProjectRowDetail(row, (detail) => ({
            ...detail,
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the schema requires the comment's `id` and types its body/author/createdAt; the thread renderer owns the rest of the record, and the recorded reply carries `id` as a NUMBER, which DetailComment permits and a narrower requirement would refuse.
            comments: [...detail.comments, result.comment as DetailComment]
          }))
        }
      } catch (err) {
        triggerError()
        reportProjectRowError(
          row,
          err instanceof Error
            ? err.message
            : translate('tasks.itemActions.addCommentFailed', 'Failed to add comment')
        )
      } finally {
        setProjectMutating(false)
      }
    },
    [activeGitHubProjectHost, client, projectCommentDraft, projectMutating, setProjectCommentDraft]
  )

  const updateProjectRowComment = useCallback(
    async (row: GitHubProjectRow, comment: DetailComment): Promise<void> => {
      if (!client || projectMutating) {
        return
      }
      const slug = splitRepositorySlug(row.content.repository)
      const commentId = Number(comment.id)
      const body = projectEditingCommentDraft.trim()
      if (!slug || !Number.isInteger(commentId) || commentId <= 0 || !body) {
        setProjectRowDetailError(
          translate(
            'tasks.projectBoard.commentNotEditableOnMobile',
            'This project comment cannot be edited from mobile.'
          )
        )
        return
      }
      setProjectMutating(true)
      setProjectRowDetailError('')
      try {
        const reply = await githubProjectCommentUpdate.request(
          client,
          {
            owner: slug.owner,
            repo: slug.repo,
            host: activeGitHubProjectHost,
            commentId,
            body
          },
          { timeoutMs: 30_000 }
        )
        const result = githubProjectCommentUpdate.interpret(reply)
        if (result.ok === false) {
          throw new Error(
            typeof result.error === 'string'
              ? result.error
              : (result.error?.message ??
                  translate('tasks.projectBoard.editCommentFailed', 'Failed to edit comment'))
          )
        }
        patchOpenProjectRowDetail(row, (detail) => ({
          ...detail,
          comments: detail.comments.map((candidate) =>
            Number(candidate.id) === commentId ? { ...candidate, body } : candidate
          )
        }))
        if (isProjectRowOpen(row)) {
          setProjectEditingCommentId(null)
          setProjectEditingCommentDraft('')
        }
      } catch (err) {
        triggerError()
        reportProjectRowError(
          row,
          err instanceof Error
            ? err.message
            : translate('tasks.projectBoard.editCommentFailed', 'Failed to edit comment')
        )
      } finally {
        setProjectMutating(false)
      }
    },
    [activeGitHubProjectHost, client, projectEditingCommentDraft, projectMutating]
  )
  return {
    mutateProjectRowIssueOrPr,
    addProjectRowComment,
    updateProjectRowComment
  }
}
