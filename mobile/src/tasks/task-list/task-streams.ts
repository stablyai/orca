import { hashKey, skipToken } from '@tanstack/react-query'
import type { HostQueryKey, HostQueryParams } from '../../query/host-query-key'
import {
  persistedHostQueryKey,
  type PersistedHostQueryKey
} from '../../query/host-query-persistence'
import { getTaskPresetQuery } from '../../../../src/shared/work-items/task-preset-query'
import { parseJiraIssueUrl } from '../../../../src/shared/jira/jira-issue-url'
import { parseGitLabIssueOrMRLink } from '../../../../src/shared/new-workspace/gitlab-links'
import { parseBoundedSmartWorkspaceLinearIssueUrlIntent } from '../../../../src/shared/new-workspace/smart-workspace-linear-intent'
import type { TaskProvider } from '../../../../src/shared/work-items/task-providers'
import type { JiraIssueFilter } from '../../../../src/shared/jira/jira-types'
import type { GiteaWorkItemFilter } from '../../../../src/shared/gitea/gitea-types'
import type { GiteaView, GitLabFilter, GitLabView } from '../mobile-tasks-view-state-types'
import { giteaForYouStreams, giteaTabStream } from '../providers/gitea/mobile-gitea-task-streams'
import type { TaskListReadInput } from './task-list-read'
import type { TaskItem } from '../mobile-tasks-project-workspace-types'
import type { GitHubRepoSources } from '../mobile-tasks-provider-detail-types'
import type { TaskListSnapshot } from '../screen-state/task-queries'
import { taskStreamKey, taskStreamStorage } from '../screen-state/task-query-storage'
import { hasSearchQualifier } from '../screen/github-task-search-field'
import { hasMoreGitHubStreamPages } from './task-stream-pagination'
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
  giteaView?: GiteaView
  giteaFilter?: GiteaWorkItemFilter
  linearFilter?: TaskListReadInput['linearFilter']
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
      : []),
    ...(sources.includes('gitea') ? giteaForYouStreams(input.repoKey) : [])
  ]
}

/** What a tab reads besides GitHub's own paged list: every source's share of For you, else the other sources. */
export function taskStreams(input: StreamInput): TaskStream[] {
  const { tab } = input
  let { sources, searchText: query } = input
  if (tab === 'for-you') {
    return forYouStreams(input)
  }
  if (hasSearchQualifier(query)) {
    // The tab adds its GitHub scope even to a pasted link, whose scheme looks like a qualifier.
    query = query.replace(/^is:(?:issue|pr) /, '').trim()
    if (!/^https?:\/\/\S+$/i.test(query)) {
      return []
    }
    if (parseGitLabIssueOrMRLink(query)) {
      sources = sources.filter((source) => source === 'gitlab')
    } else if (parseJiraIssueUrl(query)) {
      sources = sources.filter((source) => source === 'jira')
    } else if (parseBoundedSmartWorkspaceLinearIssueUrlIntent(query)) {
      sources = sources.filter((source) => source === 'linear')
    } else {
      return []
    }
  }
  const closed = input.state !== 'open'
  const gitlabFilter = input.state === 'open' ? 'opened' : input.state
  const linearFilter = closed ? 'completed' : 'open'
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
      : []),
    ...(sources.includes('gitea') ? [giteaTabStream(tab, input.state, query, input.repoKey)] : [])
  ]
}

const EMPTY_GITHUB_REPO_SOURCES: Record<string, GitHubRepoSources> = {}

type HeldTaskStreams = {
  rows: (TaskItem[] | undefined)[]
  githubRepoSources: Record<string, GitHubRepoSources>
  hasMoreByStream: boolean[]
}

export function combineHeldTaskStreams(
  results: readonly { data: unknown; dataUpdatedAt: number }[],
  base?: Record<string, GitHubRepoSources>
): HeldTaskStreams {
  const rows: (TaskItem[] | undefined)[] = []
  const hasMoreByStream: boolean[] = []
  let sourcesByTime: { updatedAt: number; sources: Record<string, GitHubRepoSources> }[] | null =
    null
  for (const { data, dataUpdatedAt } of results) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only readTaskList and the schema-checked store write these keys.
    const snapshot = data as TaskListSnapshot | undefined
    rows.push(snapshot?.items)
    hasMoreByStream.push(hasMoreGitHubStreamPages(snapshot?.pagination))
    const sources = snapshot?.github?.sources
    if (sources && Object.keys(sources).length > 0) {
      sourcesByTime ??= []
      sourcesByTime.push({ updatedAt: dataUpdatedAt, sources })
    }
  }
  if (!sourcesByTime) {
    return { rows, githubRepoSources: base ?? EMPTY_GITHUB_REPO_SOURCES, hasMoreByStream }
  }
  if (sourcesByTime.length > 1) {
    sourcesByTime.sort((a, b) => a.updatedAt - b.updatedAt)
  }
  const githubRepoSources: Record<string, GitHubRepoSources> = {}
  for (const entry of sourcesByTime) {
    Object.assign(githubRepoSources, entry.sources)
  }
  Object.assign(githubRepoSources, base)
  return { rows, githubRepoSources, hasMoreByStream }
}

export function persistedTaskStreamKeys(
  hostId: string,
  streams: readonly TaskStream[]
): PersistedHostQueryKey[] {
  return streams
    .map((stream) => persistedHostQueryKey(taskStreamStorage, taskStreamKey(hostId, stream.params)))
    .filter((key) => key !== null)
}

// Drawn by the screen and read by hand; the meta makes the write-behind keep it.
const STREAM_META = { streamBacked: true, persist: taskStreamStorage.persist }

export function taskStreamQueryOptions(
  hostId: string,
  streams: readonly TaskStream[]
): { queryKey: HostQueryKey; queryFn: typeof skipToken; meta: typeof STREAM_META }[] {
  return streams.map((stream) => ({
    queryKey: taskStreamKey(hostId, stream.params),
    queryFn: skipToken,
    meta: STREAM_META
  }))
}

export function activeTaskStreamEntries(hostId: string, streams: readonly TaskStream[]) {
  return streams.map((stream) => {
    const queryKey = taskStreamKey(hostId, stream.params)
    return { queryKey, queryHash: hashKey(queryKey) }
  })
}

export function serializedTaskStreams(
  ready: boolean,
  input: Omit<StreamInput, 'tab' | 'repoKey' | 'linearTeamKey'> & {
    tab: TasksTab | 'board'
    selectedRepoIds: ReadonlySet<string>
    selectedLinearTeamIds: ReadonlySet<string>
  }
): string {
  if (!ready || input.tab === 'board') {
    return '[]'
  }
  return JSON.stringify(
    taskStreams({
      ...input,
      tab: input.tab,
      searchText: input.searchText.trim(),
      repoKey: [...input.selectedRepoIds].sort().join('\n'),
      linearTeamKey: [...input.selectedLinearTeamIds].sort().join('\n')
    })
  )
}
