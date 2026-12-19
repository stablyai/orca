import { translate } from '../../i18n/mobile-i18n'
import { triggerError } from '../../platform/haptics/haptics'
import type { ProjectMetadataActionsModel } from './use-mobile-tasks-project-metadata-actions'
import { useCallback } from 'react'
import type { GitHubAssignableUser, GitHubDetailFile } from '../mobile-tasks-provider-detail-types'
import type { GitHubProjectRow } from '../mobile-tasks-view-state-types'
import { projectRowGitHubRepository } from '../item-detail/mobile-tasks-item-mapping'
import { splitReviewerList } from '../item-detail/mobile-tasks-reviewer-linear'
import { clearDraftIfUnchanged } from '../item-detail/task-draft-rows'
import {
  githubPullRequestChecksRead,
  githubPullRequestChecksRerun,
  githubPullRequestFileViewedWrite,
  githubReviewerRequest
} from '../item-detail/mobile-task-item-state-operations'

export function useMobileTasksProjectReviewCheckActions(model: ProjectMetadataActionsModel) {
  const {
    activeGitHubProjectHost,
    client,
    findProjectRowRepo,
    isProjectRowOpen,
    patchOpenProjectRowDetail,
    projectMutating,
    projectReviewersDraft,
    projectRowDetail,
    reportProjectRowError,
    setProjectMutating,
    setProjectReviewersDraft,
    setProjectRowDetailError,
    setProjectRowDetailRefreshSeq
  } = model
  const requestProjectGitHubReviewers = useCallback(
    async (row: GitHubProjectRow, logins?: string[]): Promise<void> => {
      const repo = findProjectRowRepo(row)
      if (!client || projectMutating || row.itemType !== 'PULL_REQUEST' || !repo) {
        return
      }
      const sentDraft = projectReviewersDraft.trim()
      const reviewers = logins ?? splitReviewerList(projectReviewersDraft)
      if (reviewers.length === 0 || !row.content.number) {
        return
      }
      setProjectMutating(true)
      setProjectRowDetailError('')
      try {
        const reply = await githubReviewerRequest.request(
          client,
          {
            repo: `id:${repo.id}`,
            prNumber: row.content.number,
            prRepo: projectRowGitHubRepository(row, activeGitHubProjectHost),
            reviewers
          },
          { timeoutMs: 30_000 }
        )
        const result = githubReviewerRequest.interpret(reply)
        if (result.ok === false) {
          throw new Error(
            result.error ??
              translate('tasks.itemActions.requestReviewersFailed', 'Failed to request reviewers')
          )
        }
        const nextReviewRequests = (() => {
          const byLogin = new Map<string, GitHubAssignableUser>()
          for (const reviewer of projectRowDetail?.provider === 'github'
            ? projectRowDetail.reviewRequests
            : []) {
            const login = reviewer.login.trim()
            if (login) {
              byLogin.set(login.toLowerCase(), reviewer)
            }
          }
          for (const login of reviewers) {
            const normalized = login.trim().replace(/^@/, '')
            if (normalized && !byLogin.has(normalized.toLowerCase())) {
              byLogin.set(normalized.toLowerCase(), {
                login: normalized,
                name: null,
                avatarUrl: null
              })
            }
          }
          return Array.from(byLogin.values())
        })()
        patchOpenProjectRowDetail(row, (detail) => ({
          ...detail,
          reviewRequests: nextReviewRequests
        }))
        if (!logins && isProjectRowOpen(row)) {
          setProjectReviewersDraft((current) => clearDraftIfUnchanged(current, sentDraft))
        }
      } catch (err) {
        triggerError()
        reportProjectRowError(
          row,
          err instanceof Error
            ? err.message
            : translate('tasks.itemActions.requestReviewersFailed', 'Failed to request reviewers')
        )
      } finally {
        setProjectMutating(false)
      }
    },
    [
      activeGitHubProjectHost,
      client,
      findProjectRowRepo,
      projectMutating,
      projectReviewersDraft,
      projectRowDetail
    ]
  )

  const refreshProjectGitHubChecks = useCallback(
    async (row: GitHubProjectRow): Promise<void> => {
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
      setProjectMutating(true)
      setProjectRowDetailError('')
      try {
        const reply = await githubPullRequestChecksRead.request(
          client,
          {
            repo: `id:${repo.id}`,
            prNumber: row.content.number,
            prRepo: projectRowGitHubRepository(row, activeGitHubProjectHost),
            headSha: projectRowDetail?.provider === 'github' ? projectRowDetail.headSha : undefined,
            noCache: true
          },
          { timeoutMs: 30_000 }
        )
        const checks = githubPullRequestChecksRead.interpret(reply)
        patchOpenProjectRowDetail(row, (detail) => ({ ...detail, checks }))
      } catch (err) {
        reportProjectRowError(
          row,
          err instanceof Error
            ? err.message
            : translate('tasks.itemActions.refreshChecksFailed', 'Failed to refresh checks')
        )
      } finally {
        setProjectMutating(false)
      }
    },
    [activeGitHubProjectHost, client, findProjectRowRepo, projectMutating, projectRowDetail]
  )

  const rerunProjectGitHubChecks = useCallback(
    async (row: GitHubProjectRow, failedOnly: boolean): Promise<void> => {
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
      setProjectMutating(true)
      setProjectRowDetailError('')
      try {
        const reply = await githubPullRequestChecksRerun.request(
          client,
          {
            repo: `id:${repo.id}`,
            prNumber: row.content.number,
            prRepo: projectRowGitHubRepository(row, activeGitHubProjectHost),
            headSha: projectRowDetail?.provider === 'github' ? projectRowDetail.headSha : undefined,
            failedOnly
          },
          { timeoutMs: 60_000 }
        )
        const result = githubPullRequestChecksRerun.interpret(reply)
        if (result.ok === false) {
          throw new Error(
            result.error ??
              translate('tasks.itemActions.rerunChecksFailed', 'Failed to rerun checks')
          )
        }
        if (isProjectRowOpen(row)) {
          setProjectRowDetailRefreshSeq((current) => current + 1)
        }
      } catch (err) {
        triggerError()
        reportProjectRowError(
          row,
          err instanceof Error
            ? err.message
            : translate('tasks.itemActions.rerunChecksFailed', 'Failed to rerun checks')
        )
      } finally {
        setProjectMutating(false)
      }
    },
    [activeGitHubProjectHost, client, findProjectRowRepo, projectMutating, projectRowDetail]
  )

  const toggleProjectGitHubFileViewed = useCallback(
    async (row: GitHubProjectRow, file: GitHubDetailFile): Promise<void> => {
      const repo = findProjectRowRepo(row)
      if (!client || projectMutating || row.itemType !== 'PULL_REQUEST' || !repo) {
        return
      }
      if (projectRowDetail?.provider !== 'github' || !projectRowDetail.pullRequestId) {
        setProjectRowDetailError(
          translate(
            'tasks.itemActions.syncViewedStateUnavailable',
            'Unable to sync viewed state for this pull request.'
          )
        )
        return
      }
      const viewed = file.viewerViewedState !== 'VIEWED'
      setProjectMutating(true)
      setProjectRowDetailError('')
      try {
        const reply = await githubPullRequestFileViewedWrite.request(
          client,
          {
            repo: `id:${repo.id}`,
            prRepo: projectRowGitHubRepository(row, activeGitHubProjectHost),
            pullRequestId: projectRowDetail.pullRequestId,
            path: file.path,
            viewed
          },
          { timeoutMs: 30_000 }
        )
        if (githubPullRequestFileViewedWrite.interpret(reply) !== true) {
          throw new Error(
            translate(
              'tasks.itemActions.syncViewedStateFailed',
              'Failed to sync viewed state with GitHub.'
            )
          )
        }
        patchOpenProjectRowDetail(row, (detail) => ({
          ...detail,
          files: detail.files.map((candidate) =>
            candidate.path === file.path
              ? { ...candidate, viewerViewedState: viewed ? 'VIEWED' : 'UNVIEWED' }
              : candidate
          )
        }))
      } catch (err) {
        triggerError()
        reportProjectRowError(
          row,
          err instanceof Error
            ? err.message
            : translate(
                'tasks.itemActions.updateViewedStateFailed',
                'Failed to update viewed state'
              )
        )
      } finally {
        setProjectMutating(false)
      }
    },
    [activeGitHubProjectHost, client, findProjectRowRepo, projectMutating, projectRowDetail]
  )
  return {
    ...model,
    requestProjectGitHubReviewers,
    refreshProjectGitHubChecks,
    rerunProjectGitHubChecks,
    toggleProjectGitHubFileViewed
  }
}

export type ProjectReviewCheckActionsModel = ReturnType<
  typeof useMobileTasksProjectReviewCheckActions
>
