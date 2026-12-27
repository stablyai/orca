import { translate } from '../../i18n/mobile-i18n'
import type { ProjectDetailLoadingModel } from './use-mobile-tasks-project-detail-loading'
import { useEffect } from 'react'
import type { GitHubIssueType } from '../mobile-tasks-view-state-types'
import {
  SHOW_MOBILE_PROJECT_METADATA_EDITORS,
  SHOW_MOBILE_PROJECT_REVIEW_PANELS
} from '../task-list/mobile-tasks-options'
import { splitRepositorySlug } from '../item-detail/mobile-tasks-item-mapping'
import {
  githubProjectAssignableUserListRead,
  githubProjectIssueTypeListRead,
  githubProjectLabelListRead
} from './mobile-task-project-board-operations'

export function useMobileTasksProjectMetadataLoading(model: ProjectDetailLoadingModel) {
  const {
    activeGitHubProjectHost,
    client,
    projectIssueTypeRepository,
    projectMetadataRepository,
    projectMetadataSeedLogins,
    setProjectAssignableUsers,
    setProjectAssignableUsersError,
    setProjectAssignableUsersLoading,
    setProjectAvailableLabels,
    setProjectIssueTypes,
    setProjectIssueTypesError,
    setProjectIssueTypesLoading,
    setProjectLabelsError,
    setProjectLabelsLoading,
    tasksSupported
  } = model
  useEffect(() => {
    if (!SHOW_MOBILE_PROJECT_METADATA_EDITORS) {
      return
    }
    const slug = splitRepositorySlug(projectMetadataRepository)
    if (!tasksSupported || !client || !slug) {
      setProjectAvailableLabels([])
      setProjectLabelsLoading(false)
      setProjectLabelsError('')
      return
    }

    let stale = false
    setProjectAvailableLabels([])
    setProjectLabelsError('')
    setProjectLabelsLoading(true)
    void githubProjectLabelListRead
      .request(
        client,
        { owner: slug.owner, repo: slug.repo, host: activeGitHubProjectHost },
        { timeoutMs: 30_000 }
      )
      .then((response) => {
        if (stale) {
          return
        }
        const result = githubProjectLabelListRead.interpret(response)
        if (!result.ok) {
          throw new Error(
            result.error?.message ??
              translate('tasks.itemActions.loadLabelsFailed', 'Failed to load labels')
          )
        }
        setProjectAvailableLabels(result.labels ?? [])
      })
      .catch((err) => {
        if (!stale) {
          setProjectLabelsError(
            err instanceof Error
              ? err.message
              : translate('tasks.itemActions.loadLabelsFailed', 'Failed to load labels')
          )
        }
      })
      .finally(() => {
        if (!stale) {
          setProjectLabelsLoading(false)
        }
      })

    return () => {
      stale = true
    }
  }, [activeGitHubProjectHost, client, projectMetadataRepository, tasksSupported])

  useEffect(() => {
    if (!SHOW_MOBILE_PROJECT_METADATA_EDITORS && !SHOW_MOBILE_PROJECT_REVIEW_PANELS) {
      return
    }
    const slug = splitRepositorySlug(projectMetadataRepository)
    if (!tasksSupported || !client || !slug) {
      setProjectAssignableUsers([])
      setProjectAssignableUsersLoading(false)
      setProjectAssignableUsersError('')
      return
    }

    let stale = false
    setProjectAssignableUsers([])
    setProjectAssignableUsersError('')
    setProjectAssignableUsersLoading(true)
    void githubProjectAssignableUserListRead
      .request(
        client,
        {
          owner: slug.owner,
          repo: slug.repo,
          host: activeGitHubProjectHost,
          ...(projectMetadataSeedLogins ? { seedLogins: projectMetadataSeedLogins.split(',') } : {})
        },
        { timeoutMs: 30_000 }
      )
      .then((response) => {
        if (stale) {
          return
        }
        const result = githubProjectAssignableUserListRead.interpret(response)
        if (!result.ok) {
          throw new Error(
            result.error?.message ??
              translate('tasks.itemActions.loadAssigneesFailed', 'Failed to load assignees')
          )
        }
        setProjectAssignableUsers(result.users ?? [])
      })
      .catch((err) => {
        if (!stale) {
          setProjectAssignableUsersError(
            err instanceof Error
              ? err.message
              : translate('tasks.itemActions.loadAssigneesFailed', 'Failed to load assignees')
          )
        }
      })
      .finally(() => {
        if (!stale) {
          setProjectAssignableUsersLoading(false)
        }
      })

    return () => {
      stale = true
    }
  }, [
    activeGitHubProjectHost,
    client,
    projectMetadataRepository,
    projectMetadataSeedLogins,
    tasksSupported
  ])

  useEffect(() => {
    if (!SHOW_MOBILE_PROJECT_METADATA_EDITORS) {
      return
    }
    const slug = splitRepositorySlug(projectIssueTypeRepository)
    if (!tasksSupported || !client || !slug) {
      setProjectIssueTypes([])
      setProjectIssueTypesLoading(false)
      setProjectIssueTypesError('')
      return
    }

    let stale = false
    setProjectIssueTypes([])
    setProjectIssueTypesError('')
    setProjectIssueTypesLoading(true)
    void githubProjectIssueTypeListRead
      .request(
        client,
        { owner: slug.owner, repo: slug.repo, host: activeGitHubProjectHost },
        { timeoutMs: 30_000 }
      )
      .then((response) => {
        if (stale) {
          return
        }
        const result = githubProjectIssueTypeListRead.interpret(response)
        if (!result.ok) {
          throw new Error(
            result.error?.message ??
              translate('tasks.projectBoard.loadIssueTypesFailed', 'Failed to load issue types')
          )
        }
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the schema requires the `id` the issue-type write sends and types `name`; `color` and `description` are declared non-nullable by GitHubIssueType but absent from the recorded reply, so requiring them would drop a row main renders.
        setProjectIssueTypes((result.types ?? []) as GitHubIssueType[])
      })
      .catch((err) => {
        if (!stale) {
          setProjectIssueTypesError(
            err instanceof Error
              ? err.message
              : translate('tasks.projectBoard.loadIssueTypesFailed', 'Failed to load issue types')
          )
        }
      })
      .finally(() => {
        if (!stale) {
          setProjectIssueTypesLoading(false)
        }
      })

    return () => {
      stale = true
    }
  }, [activeGitHubProjectHost, client, projectIssueTypeRepository, tasksSupported])
  return model
}

export type ProjectMetadataLoadingModel = ReturnType<typeof useMobileTasksProjectMetadataLoading>
