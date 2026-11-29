import type { PickerOption } from '../../components/sheets/PickerModal'
import {
  resolveJiraAutoName,
  resolveLinearAutoName,
  resolveWorkItemAutoName
} from '../../new-workspace/source-selection/composer-linked-work-item'
import type { GitHubProjectSettings } from '../project-board/github-project-reference'
import type { GitHubProjectSortDirection } from '../../../../src/shared/github/projects/project-types'
import type { ProjectGroup } from '../../../../src/shared/github/projects/project-group-sort'
import type {
  GitHubProjectRow,
  LinearDisplayProperty,
  LinearFilter,
  LinearGroupBy,
  LinearOrderBy,
  TaskSort
} from '../mobile-tasks-view-state-types'
import type { ActionableTaskItem } from '../mobile-tasks-project-workspace-types'
import type { LinearMobileIssue as LinearIssue } from '../providers/linear/linear-mobile-issue-read'
import type { Translate } from '../../i18n/mobile-i18n'

export function linearFilterOptions(t: Translate): PickerOption<LinearFilter>[] {
  return [
    {
      value: 'all',
      label: t('tasks.options.all', 'All'),
      subtitle: t('tasks.options.linearAllDescription', 'Open issues across connected workspaces')
    },
    {
      value: 'assigned',
      label: t('tasks.options.myIssues', 'My Issues'),
      subtitle: t('tasks.options.linearAssignedDescription', 'Issues assigned to you')
    },
    {
      value: 'created',
      label: t('tasks.options.createdState', 'Created'),
      subtitle: t('tasks.options.linearCreatedDescription', 'Issues created by you')
    },
    {
      value: 'completed',
      label: t('tasks.options.completedState', 'Completed'),
      subtitle: t('tasks.options.linearCompletedDescription', 'Recently completed issues')
    }
  ]
}

export function taskWorkspaceFallback(item: ActionableTaskItem): string {
  if (item.provider === 'github' || item.provider === 'gitlab' || item.provider === 'gitea') {
    return `${item.source.type}-${item.source.number}`
  }
  if (item.provider === 'jira') {
    return item.source.key.toLowerCase()
  }
  return item.source.identifier.toLowerCase()
}

// The composer's seed for the same source, so Start work names the workspace as desktop does.
function taskWorkspaceSeedName(item: ActionableTaskItem): string {
  switch (item.provider) {
    case 'github':
    case 'gitlab':
    case 'gitea':
      return resolveWorkItemAutoName({
        type: item.source.type,
        number: item.source.number,
        title: item.source.title,
        provider: item.provider
      })
    case 'linear':
      return resolveLinearAutoName(item.source)
    case 'jira':
      return resolveJiraAutoName(item.source)
  }
}

export function taskWorkspaceSuggestedName(item: ActionableTaskItem): string {
  return taskWorkspaceSeedName(item) || taskWorkspaceFallback(item)
}

// Keep provider reaction content unchanged; this legacy emoji map does not match GitHub tokens or GitLab’s absent content.
export const COMMENT_REACTION_EMOJI: Record<string, string> = {
  thumbs_up: '+1',
  thumbs_down: '-1',
  laugh: 'laugh',
  confused: 'confused',
  heart: 'heart',
  hooray: 'hooray',
  rocket: 'rocket',
  eyes: 'eyes'
}

export function linearGroupOptions(t: Translate): PickerOption<LinearGroupBy>[] {
  return [
    { value: 'none', label: t('tasks.options.noGrouping', 'No grouping') },
    { value: 'status', label: t('tasks.options.status', 'Status') },
    { value: 'assignee', label: t('tasks.options.assignee', 'Assignee') },
    { value: 'priority', label: t('tasks.options.priority', 'Priority') },
    { value: 'team', label: t('tasks.options.team', 'Team') }
  ]
}

export function linearOrderOptions(t: Translate): PickerOption<LinearOrderBy>[] {
  return [
    { value: 'priority', label: t('tasks.options.priority', 'Priority') },
    { value: 'updated', label: t('tasks.options.updated', 'Updated') },
    { value: 'identifier', label: t('tasks.options.identifier', 'Identifier') }
  ]
}

export function linearDisplayOptions(t: Translate): PickerOption<LinearDisplayProperty>[] {
  return [
    { value: 'state', label: t('tasks.options.status', 'Status') },
    { value: 'priority', label: t('tasks.options.priority', 'Priority') },
    { value: 'assignee', label: t('tasks.options.assignee', 'Assignee') },
    { value: 'team', label: t('tasks.options.team', 'Team') },
    { value: 'labels', label: t('tasks.options.labels', 'Labels') },
    { value: 'updated', label: t('tasks.options.updated', 'Updated') }
  ]
}

export const DEFAULT_LINEAR_DISPLAY_PROPERTIES: LinearDisplayProperty[] = [
  'state',
  'priority',
  'assignee',
  'team',
  'labels',
  'updated'
]

export function sortOptions(t: Translate): PickerOption<TaskSort>[] {
  return [
    { value: 'updated', label: t('tasks.options.newest', 'Newest') },
    { value: 'repository', label: t('tasks.options.repository', 'Repository') }
  ]
}

export type ProjectSortOverride = { fieldId: string; direction: GitHubProjectSortDirection }

export type ProjectListEntry =
  | { type: 'group'; group: ProjectGroup; collapsed: boolean }
  | { type: 'row'; row: GitHubProjectRow }

export type LinearIssueSection = {
  key: string
  label: string
  color: string
  issues: LinearIssue[]
}

export const PROJECT_VIEW_DEFAULT_SORT = '__view_default__'

// The desktop runs four gh operations at once; more would wait there against the phone's 30 s request deadline.
export const GITHUB_REPO_CONCURRENCY = 4

export const MAX_RENDERED_PR_DIFF_LINES = 400

export const GITLAB_PER_PAGE = 50

export const LINEAR_LIMIT = 50

// Child sheets must layer over parents that remain mounted during dismissal.
export const TASK_SECONDARY_DRAWER_Z_INDEX = 1100

export const SHOW_MOBILE_DETAIL_LABEL_CHIPS = false

export const SHOW_MOBILE_DETAIL_METADATA_EDITORS = false

export const SHOW_MOBILE_DETAIL_REVIEW_PANELS = false

export const SHOW_MOBILE_COMMENT_THREAD_TOOLS = false

export const SHOW_MOBILE_PROJECT_METADATA_EDITORS = false

export const SHOW_MOBILE_PROJECT_REVIEW_PANELS = false

export const EMPTY_GITHUB_PROJECT_SETTINGS: GitHubProjectSettings = {
  pinned: [],
  recent: [],
  lastViewByProject: {},
  activeProject: null
}
