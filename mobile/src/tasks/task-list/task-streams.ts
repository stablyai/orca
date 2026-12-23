import type { HostQueryParams } from '../../query/host-query-key'
import { getTaskPresetQuery } from '../../../../src/shared/work-items/task-preset-query'
import type { TaskProvider } from '../../../../src/shared/work-items/task-providers'
import type { JiraIssueFilter } from '../../../../src/shared/jira/jira-types'
import type { GitLabFilter, GitLabView, LinearFilter } from '../mobile-tasks-view-state-types'
import { hasSearchQualifier } from '../screen/github-task-search-field'
import type { TasksTab, TaskState } from './task-view'

export type TaskSection = 'review' | 'mine' | 'assigned'

/** One read behind a tab: a source, and what to ask it for. */
export type TaskStream = {
  provider: TaskProvider
  /** The For you section its rows go in; GitLab to-dos pick theirs by row. */
  section?: TaskSection
  params: HostQueryParams
  query: string
  gitlabView?: GitLabView
  gitlabFilter?: GitLabFilter
  gitlabInbox?: string | null
  linearFilter?: LinearFilter
  jiraFilter?: JiraIssueFilter
}

type StreamInput = {
  tab: TasksTab
  state: TaskState
  sources: readonly TaskProvider[]
  searchText: string
  repoKey: string
  /** The checkout whose account's to-dos to read; null for the first. */
  gitlabInbox: string | null
  jiraSite: string | null
  linearWorkspace: string | null
  linearTeamKey: string
}

const FOR_YOU_GITHUB = [
  { section: 'review', preset: 'review', kind: 'prs' },
  { section: 'mine', preset: 'my-prs', kind: 'prs' },
  { section: 'assigned', preset: 'my-issues', kind: 'issues' }
] as const

function forYouStreams(input: StreamInput): TaskStream[] {
  const { sources } = input
  return [
    ...(sources.includes('github')
      ? FOR_YOU_GITHUB.map(({ section, preset, kind }) => {
          const query = getTaskPresetQuery(preset)
          return {
            provider: 'github' as const,
            section,
            query,
            params: { provider: 'github', kind, query, repos: input.repoKey }
          }
        })
      : []),
    ...(sources.includes('linear')
      ? [
          {
            provider: 'linear' as const,
            section: 'assigned' as const,
            query: '',
            linearFilter: 'assigned' as const,
            params: { provider: 'linear', filter: 'assigned', workspace: input.linearWorkspace }
          }
        ]
      : []),
    ...(sources.includes('jira')
      ? [
          {
            provider: 'jira' as const,
            section: 'assigned' as const,
            query: '',
            jiraFilter: 'assigned' as const,
            params: { provider: 'jira', filter: 'assigned', site: input.jiraSite }
          }
        ]
      : []),
    ...(sources.includes('gitlab')
      ? [
          {
            provider: 'gitlab' as const,
            query: '',
            gitlabView: 'todos' as const,
            gitlabInbox: input.gitlabInbox,
            params: { provider: 'gitlab', view: 'todos', inboxSource: input.gitlabInbox ?? '' }
          }
        ]
      : [])
  ]
}

/** What a tab reads besides GitHub's own paged list: every source's share of For you, else the other sources. */
export function taskStreams(input: StreamInput): TaskStream[] {
  const { tab, sources, searchText: query } = input
  if (tab === 'for-you') {
    return forYouStreams(input)
  }
  // `label:bug` is GitHub's language; the others would look for those words.
  if (hasSearchQualifier(query)) {
    return []
  }
  const closed = input.state !== 'open'
  const gitlabFilter = input.state === 'open' ? 'opened' : input.state
  const linearFilter = closed ? 'completed' : 'all'
  const jiraFilter = closed ? 'done' : 'all'
  return [
    ...(tab === 'issues' && sources.includes('linear')
      ? [
          {
            provider: 'linear' as const,
            query,
            linearFilter,
            params: {
              provider: 'linear',
              filter: linearFilter,
              query,
              workspace: input.linearWorkspace,
              teams: input.linearTeamKey
            }
          } satisfies TaskStream
        ]
      : []),
    ...(tab === 'issues' && sources.includes('jira')
      ? [
          {
            provider: 'jira' as const,
            query,
            jiraFilter,
            params: { provider: 'jira', filter: jiraFilter, query, site: input.jiraSite }
          } satisfies TaskStream
        ]
      : []),
    ...(sources.includes('gitlab')
      ? [
          {
            provider: 'gitlab' as const,
            query,
            gitlabView: 'project',
            gitlabFilter,
            params: {
              provider: 'gitlab',
              view: 'project',
              filter: gitlabFilter,
              query,
              repos: input.repoKey
            }
          } satisfies TaskStream
        ]
      : [])
  ]
}
