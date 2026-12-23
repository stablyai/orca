import { translate } from '../../i18n/mobile-i18n'
import { triggerError, triggerSuccess } from '../../platform/haptics/haptics'
import { requireGitHubTaskTarget, sameGitHubTask } from '../item-detail/github-task-identity'
import { withGitHubTargetOperation } from '../../source-control/review/github-operations/github-work-item-operation'
import type { ProjectReviewCheckActionsModel } from './use-mobile-tasks-project-review-check-actions'
import { useCallback } from 'react'
import type { DetailComment, GitHubDetailFile } from '../mobile-tasks-provider-detail-types'
import type { GitHubProjectRow } from '../mobile-tasks-view-state-types'
import type { HostedReviewMergeMethod, TaskItem } from '../mobile-tasks-project-workspace-types'
import { projectRowGitHubRepository } from '../item-detail/mobile-tasks-item-mapping'
import {
  githubIssueUpdate,
  githubPullRequestFileContentsRead,
  githubPullRequestMerge,
  githubPullRequestStateUpdate
} from '../item-detail/mobile-task-item-state-operations'
import { githubReviewCommentWrite } from '../item-detail/mobile-task-item-comment-operations'
import { deleteDraftIfUnchanged } from '../item-detail/task-draft-rows'
import {
  type ProjectBoardTaskSyncModel,
  projectRowRemovedTask,
  useProjectBoardTaskSync
} from './use-project-board-task-sync'

export type ProjectFileMergeActionsInput = Pick<
  ProjectReviewCheckActionsModel,
  | 'claimPublication'
  | 'activeGitHubProjectHost'
  | 'client'
  | 'expandedPrFilePath'
  | 'findProjectRowRepo'
  | 'captureTaskListRefresh'
  | 'invalidateTaskStreams'
  | 'isProjectRowOpen'
  | 'patchOpenProjectRowDetail'
  | 'prFileCommentDrafts'
  | 'prFileContents'
  | 'projectMutating'
  | 'projectRowDetail'
  | 'reportProjectRowError'
  | 'setActionItem'
  | 'setError'
  | 'setExpandedPrFilePath'
  | 'setGithubProjectTable'
  | 'tryBeginMutation'
  | 'setPrFileCommentDrafts'
  | 'setPrFileContents'
  | 'beginFileLoad'
  | 'setProjectMutating'
  | 'setProjectRowDetailError'
  | 'setProjectRowItem'
> &
  Partial<ProjectBoardTaskSyncModel>

export function useMobileTasksProjectFileMergeActions<Model extends ProjectFileMergeActionsInput>(
  model: Model
) {
  const {
    claimPublication,
    activeGitHubProjectHost,
    client,
    expandedPrFilePath,
    findProjectRowRepo,
    captureTaskListRefresh,
    isProjectRowOpen,
    patchOpenProjectRowDetail,
    prFileCommentDrafts,
    prFileContents,
    projectMutating,
    projectRowDetail,
    reportProjectRowError,
    setActionItem,
    setError,
    setExpandedPrFilePath,
    setGithubProjectTable,
    tryBeginMutation,
    setPrFileCommentDrafts,
    setPrFileContents,
    beginFileLoad,
    setProjectMutating,
    setProjectRowDetailError,
    setProjectRowItem
  } = model
  const captureProjectBoardTaskSync = useProjectBoardTaskSync(model)
  const loadProjectGitHubFileContents = useCallback(
    async (row: GitHubProjectRow, file: GitHubDetailFile): Promise<void> => {
      const repo = findProjectRowRepo(row)
      if (
        !client ||
        row.itemType !== 'PULL_REQUEST' ||
        !repo ||
        !row.content.number ||
        projectRowDetail?.provider !== 'github' ||
        !projectRowDetail.headSha ||
        !projectRowDetail.baseSha
      ) {
        setProjectRowDetailError(
          translate(
            'tasks.itemActions.loadFileContentsUnavailable',
            'Unable to load file contents for this pull request.'
          )
        )
        return
      }
      const request = beginFileLoad(
        file.path,
        claimPublication(null),
        () => void loadProjectGitHubFileContents(row, file)
      )
      setProjectRowDetailError('')
      try {
        const reply = await githubPullRequestFileContentsRead.request(
          client,
          {
            repo: `id:${repo.id}`,
            prNumber: row.content.number,
            prRepo: projectRowGitHubRepository(row, activeGitHubProjectHost),
            path: file.path,
            oldPath: file.oldPath,
            status: file.status ?? 'modified',
            headSha: projectRowDetail.headSha,
            baseSha: projectRowDetail.baseSha
          },
          { timeoutMs: 30_000 }
        )
        const contents = githubPullRequestFileContentsRead.interpret(reply)
        if (request.canPublish()) {
          setPrFileContents((current) => ({ ...current, [file.path]: contents }))
        }
      } catch (err) {
        if (!request.canPublish()) {
          return
        }
        setProjectRowDetailError(
          err instanceof Error
            ? err.message
            : translate('tasks.itemActions.loadFileContentsFailed', 'Failed to load file contents')
        )
      } finally {
        request.finish()
      }
    },
    [
      beginFileLoad,
      claimPublication,
      activeGitHubProjectHost,
      client,
      findProjectRowRepo,
      projectRowDetail
    ]
  )

  const toggleProjectGitHubFileExpansion = useCallback(
    async (row: GitHubProjectRow, file: GitHubDetailFile): Promise<void> => {
      if (expandedPrFilePath === file.path) {
        setExpandedPrFilePath(null)
        return
      }
      setExpandedPrFilePath(file.path)
      if (prFileContents[file.path]) {
        return
      }
      await loadProjectGitHubFileContents(row, file)
    },
    [expandedPrFilePath, loadProjectGitHubFileContents, prFileContents]
  )

  const addProjectGitHubFileReviewComment = useCallback(
    async (row: GitHubProjectRow, file: GitHubDetailFile, line: number): Promise<void> => {
      const repo = findProjectRowRepo(row)
      if (
        !client ||
        projectMutating ||
        row.itemType !== 'PULL_REQUEST' ||
        !repo ||
        !row.content.number
      ) {
        return
      }
      if (projectRowDetail?.provider !== 'github' || !projectRowDetail.headSha) {
        setProjectRowDetailError(
          translate(
            'tasks.itemActions.missingPrHeadSha',
            'Unable to comment without the PR head SHA.'
          )
        )
        return
      }
      const draftKey = `${file.path}:${line}`
      const body = (prFileCommentDrafts[draftKey] ?? '').trim()
      if (!body) {
        return
      }
      setProjectMutating(true)
      setProjectRowDetailError('')
      try {
        const reply = await githubReviewCommentWrite.request(
          client,
          {
            repo: `id:${repo.id}`,
            prNumber: row.content.number,
            prRepo: projectRowGitHubRepository(row, activeGitHubProjectHost),
            commitId: projectRowDetail.headSha,
            path: file.path,
            line,
            body
          },
          { timeoutMs: 30_000 }
        )
        const result = githubReviewCommentWrite.interpret(reply)
        if (result.ok === false) {
          throw new Error(
            result.error ??
              translate('tasks.itemActions.addReviewCommentFailed', 'Failed to add review comment')
          )
        }
        const comment: DetailComment = result.comment ?? {
          id: `local-${Date.now()}`,
          author: 'You',
          body,
          createdAt: new Date().toISOString(),
          path: file.path,
          line
        }
        if (isProjectRowOpen(row)) {
          setPrFileCommentDrafts((current) => deleteDraftIfUnchanged(current, draftKey, body))
        }
        patchOpenProjectRowDetail(row, (detail) => ({
          ...detail,
          comments: [...detail.comments, comment]
        }))
      } catch (err) {
        triggerError()
        reportProjectRowError(
          row,
          err instanceof Error
            ? err.message
            : translate('tasks.itemActions.addReviewCommentFailed', 'Failed to add review comment')
        )
      } finally {
        setProjectMutating(false)
      }
    },
    [
      activeGitHubProjectHost,
      client,
      findProjectRowRepo,
      prFileCommentDrafts,
      projectMutating,
      projectRowDetail
    ]
  )

  const mergeProjectGitHubPullRequest = useCallback(
    async (row: GitHubProjectRow, method: HostedReviewMergeMethod): Promise<void> => {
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
      const syncTaskLists = captureProjectBoardTaskSync()
      setProjectMutating(true)
      setProjectRowDetailError('')
      try {
        const reply = await githubPullRequestMerge.request(
          client,
          {
            repo: `id:${repo.id}`,
            prNumber: row.content.number,
            prRepo: projectRowGitHubRepository(row, activeGitHubProjectHost),
            method,
            expectedHeadSha:
              projectRowDetail?.provider === 'github' ? projectRowDetail.headSha : undefined
          },
          { timeoutMs: 60_000 }
        )
        const result = githubPullRequestMerge.interpret(reply)
        if (result.ok === false) {
          throw new Error(
            result.error ??
              translate('tasks.projectBoard.mergePullRequestFailed', 'Failed to merge pull request')
          )
        }
        triggerSuccess()
        syncTaskLists(projectRowRemovedTask(row, repo, 'pr', activeGitHubProjectHost))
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
        reportProjectRowError(
          row,
          err instanceof Error
            ? err.message
            : translate('tasks.projectBoard.mergePullRequestFailed', 'Failed to merge pull request')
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
      projectMutating,
      projectRowDetail
    ]
  )

  const toggleGitHubStatus = useCallback(
    async (item: Extract<TaskItem, { provider: 'github' }>): Promise<void> => {
      if (!client || item.source.state === 'merged') {
        return
      }
      const finish = tryBeginMutation()
      if (!finish) {
        return
      }
      const refreshList = captureTaskListRefresh()
      setError('')
      const nextState = item.source.state === 'closed' ? 'open' : 'closed'
      const isCurrent = claimPublication(item)
      try {
        const target = requireGitHubTaskTarget(item.source)
        const updated =
          item.source.type === 'issue'
            ? githubIssueUpdate.interpret(
                await withGitHubTargetOperation({
                  client,
                  params: { repo: `id:${item.source.repoId}` },
                  ownerRepo: target.repository,
                  issueTarget: target,
                  send: (selected, exact, options) =>
                    githubIssueUpdate.request(
                      selected,
                      {
                        repo: `id:${item.source.repoId}`,
                        number: item.source.number,
                        updates: { state: nextState },
                        ...exact
                      },
                      options
                    )
                })
              )
            : githubPullRequestStateUpdate.interpret(
                await githubPullRequestStateUpdate.request(client, {
                  repo: `id:${item.source.repoId}`,
                  prNumber: item.source.number,
                  prRepo: target.repository,
                  updates: { state: nextState }
                })
              )
        if (updated.ok === false) {
          throw new Error(
            updated.error ??
              translate(
                'tasks.projectBoard.updateGitHubStatusFailed',
                'Failed to update GitHub status'
              )
          )
        }
        refreshList(item)
        if (!isCurrent()) {
          return
        }
        setActionItem((current) => (sameGitHubTask(current, item) ? null : current))
      } catch (err) {
        if (!isCurrent()) {
          return
        }
        triggerError()
        setError(
          err instanceof Error
            ? err.message
            : translate('tasks.projectBoard.updateStatusFailed', 'Failed to update status')
        )
      } finally {
        finish()
      }
    },
    [claimPublication, client, captureTaskListRefresh, tryBeginMutation]
  )
  return {
    ...model,
    toggleProjectGitHubFileExpansion,
    addProjectGitHubFileReviewComment,
    mergeProjectGitHubPullRequest,
    toggleGitHubStatus
  }
}

export type ProjectFileMergeActionsModel = ProjectReviewCheckActionsModel &
  ReturnType<typeof useMobileTasksProjectFileMergeActions>
