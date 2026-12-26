import { translate } from '../../i18n/mobile-i18n'
import { triggerError } from '../../platform/haptics/haptics'
import type { WorkspaceCreateActionsModel } from '../workspace-creation/use-mobile-tasks-workspace-create-actions'
import { useCallback } from 'react'
import type { DetailComment, GitHubWorkItem } from '../mobile-tasks-provider-detail-types'
import type { GitHubProjectRow } from '../mobile-tasks-view-state-types'
import {
  englishStatusFallback,
  projectRowStatusLabel,
  projectRowType,
  splitRepositorySlug
} from '../item-detail/mobile-tasks-item-mapping'
import {
  githubProjectCommentUpdate,
  githubProjectCommentWrite,
  githubProjectIssueUpdate,
  githubProjectPullRequestUpdate
} from './mobile-task-project-board-operations'
import { isWriteUnconfirmed, sendRememberedWrite } from '../../transport/rpc/remembered-write'
import { projectRowTaskItem, useProjectBoardTaskSync } from './use-project-board-task-sync'

export function useMobileTasksProjectWorkspaceCommentActions(model: WorkspaceCreateActionsModel) {
  const {
    activeGitHubProjectHost,
    client,
    findProjectRowRepo,
    isProjectRowOpen,
    openWorkspaceCreate,
    patchOpenProjectRowDetail,
    projectCommentDraft,
    projectEditingCommentDraft,
    projectMutating,
    reportProjectRowError,
    setError,
    setGithubProjectTable,
    setProjectCommentDraft,
    setProjectEditingCommentDraft,
    setProjectEditingCommentId,
    setProjectMutating,
    setProjectRepoNotInOrca,
    setProjectRowDetailError,
    setProjectRowItem,
    tasksSupported
  } = model
  const captureProjectBoardTaskSync = useProjectBoardTaskSync(model)
  const createWorkspaceFromProjectRow = useCallback(
    async (row: GitHubProjectRow, githubHost?: string): Promise<void> => {
      if (!tasksSupported) {
        return
      }
      const kind = projectRowType(row)
      const repo = findProjectRowRepo(row, githubHost)
      if (!kind || !row.content.number || !row.content.url) {
        setError(
          translate(
            'tasks.projectBoard.addRepoBeforeCreateWorkspace',
            'Add the project item repository to Orca before creating a workspace.'
          )
        )
        return
      }
      if (!repo) {
        const slug = splitRepositorySlug(row.content.repository)
        setProjectRepoNotInOrca({
          owner: slug?.owner ?? 'Unknown',
          repo: slug?.repo ?? row.content.repository ?? 'repository',
          url: row.content.url ?? null,
          ...(slug ? { row, githubHost: githubHost ?? activeGitHubProjectHost } : {})
        })
        return
      }
      const state: GitHubWorkItem['state'] =
        row.content.state === 'MERGED'
          ? 'merged'
          : row.content.state === 'CLOSED'
            ? 'closed'
            : row.content.isDraft
              ? 'draft'
              : 'open'
      const source: GitHubWorkItem = {
        id: row.id,
        type: kind,
        number: row.content.number,
        title: row.content.title,
        state,
        url: row.content.url,
        labels: row.content.labels.map((label) => label.name),
        updatedAt: row.updatedAt,
        author: null,
        repoId: repo.id,
        repoName: repo.displayName
      }
      openWorkspaceCreate({
        key: `github-project:${row.id}`,
        provider: 'github',
        title: row.content.title,
        subtitle: `${repo.displayName} #${row.content.number}`,
        status: projectRowStatusLabel(row, englishStatusFallback),
        updatedAt: row.updatedAt,
        source
      })
    },
    [findProjectRowRepo, openWorkspaceCreate, tasksSupported]
  )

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
        const { number } = row.content
        const { reply } = await sendRememberedWrite(
          client,
          {
            method: githubProjectCommentWrite.operation.method,
            options: { timeoutMs: 30_000 },
            reconnectWaitMs: 30_000
          },
          (host, clientWriteId) =>
            githubProjectCommentWrite.request(
              host,
              {
                owner: slug.owner,
                repo: slug.repo,
                host: activeGitHubProjectHost,
                number,
                body,
                clientWriteId
              },
              { timeoutMs: 30_000 }
            )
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
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the schema requires the comment's `id` and types its body/author/createdAt; the thread renderer owns the rest of the record, and the recorded reply carries `id` as a NUMBER, which DetailComment permits and a narrower requirement would refuse.
          const posted = result.comment as DetailComment
          // The thread reloads after a reconnect, so it may already show the comment.
          patchOpenProjectRowDetail(row, (detail) =>
            detail.comments.some((comment) => String(comment.id) === String(posted.id))
              ? detail
              : { ...detail, comments: [...detail.comments, posted] }
          )
        }
      } catch (err) {
        triggerError()
        reportProjectRowError(
          row,
          isWriteUnconfirmed(err)
            ? translate(
                'tasks.commentSend.unconfirmed',
                'Not confirmed. Check the thread before sending again.'
              )
            : err instanceof Error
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
    ...model,
    createWorkspaceFromProjectRow,
    mutateProjectRowIssueOrPr,
    addProjectRowComment,
    updateProjectRowComment
  }
}

export type ProjectWorkspaceCommentActionsModel = ReturnType<
  typeof useMobileTasksProjectWorkspaceCommentActions
>
