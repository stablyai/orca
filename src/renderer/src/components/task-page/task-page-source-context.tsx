import { githubCandidateOwner } from '@/store/github/sources/source-preference-ownership'
import { getTaskPageRepoSourceContext } from '@/lib/work-items/task-repo-source-context'
import { LIST_TABLE_SPAN_TRACKS_CLASS } from '@/lib/list-interaction/list-table-layout'
export {
  getTaskPageRepoSourceContext,
  buildGitLabProviderIdentity
} from '@/lib/work-items/task-repo-source-context'
import type {
  GitLabTaskFilter,
  GitLabIssueFilter
} from '@/components/task-page/task-page-localized-options'
import type { GitHubWorkItem } from '../../../../shared/github/work-items/work-item-types'
import type { GitLabWorkItem } from '../../../../shared/gitlab/gitlab-types'
import type { JiraIssue } from '../../../../shared/jira/jira-types'
import type { ItsaplanIssue } from '../../../../shared/itsaplan/itsaplan-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { TaskPageRepoCacheRowInput } from './task-page-cache-selectors'
import {
  getLinkedWorkItemWorkspaceName,
  getLinkedWorkItemSuggestedName
} from '../../../../shared/workspace/naming/workspace-name'
import { getJiraIssueKeyCasingSeedOptions } from '@/lib/work-items/jira/jira-issue-key-casing'
import {
  type TaskSourceContext,
  getTaskSourceCacheScope
} from '../../../../shared/work-items/task-source-context'
import type { ExecutionHostRegistryEntry } from '../../../../shared/execution-host/execution-host-registry-entry'
import {
  getAccountBackedTaskSourceSummary,
  type TaskSourceContextSummary,
  type TaskSourceHostAvailability
} from './source-selection/task-source-context-summary'
import { TASK_SOURCE_CONTEXT_RUNTIME_CAPABILITY } from '../../../../shared/work-items/task-source-runtime-capabilities'
import { cn } from '@/lib/class-names'
import { formatUiRelativeTimeFromDate } from '@/i18n/relative-time-format'
import type { Translate } from '@/i18n/use-translate'
export function isGitLabMRFilter(
  value: GitLabTaskFilter | GitLabIssueFilter
): value is GitLabTaskFilter {
  return value === 'opened' || value === 'merged' || value === 'closed' || value === 'all'
}
export function isGitLabIssueFilter(
  value: GitLabTaskFilter | GitLabIssueFilter
): value is GitLabIssueFilter {
  return value === 'opened' || value === 'assigned-to-me'
}
export const TASK_SEARCH_DEBOUNCE_MS = 300
export const LINEAR_ITEM_LIMIT = 36
export const JIRA_ITEM_LIMIT = 50
export const PR_CHECKS_EAGER_PREFETCH_LIMIT = 20
export const GITHUB_TASK_GRID_CLASS = `${LIST_TABLE_SPAN_TRACKS_CLASS} grid-cols-[72px_minmax(320px,1fr)_84px_100px_92px_122px]`
export const GITHUB_PR_TASK_GRID_CLASS = `${LIST_TABLE_SPAN_TRACKS_CLASS} grid-cols-[72px_minmax(360px,2fr)_132px_128px_132px_92px_158px]`
// Why: sticky cells need the row's opaque, animated surface to prevent bleed and hover flashes.
export const GITHUB_TASK_ROW_SURFACE_CLASS = 'bg-background transition-colors'
export const GITHUB_TASK_ROW_HOVER_SURFACE_CLASS = 'group-hover/github-task-row:bg-accent'
export const GITHUB_TASK_HEADER_SURFACE_CLASS =
  '[background:color-mix(in_srgb,var(--muted)_25%,var(--background))]'
export function getGitHubWorkItemWorkspaceSeed(item: GitHubWorkItem): string {
  return getLinkedWorkItemWorkspaceName(item)?.seedName ?? getLinkedWorkItemSuggestedName(item)
}
export function getGitLabWorkItemWorkspaceSeed(item: GitLabWorkItem): string {
  return (
    getLinkedWorkItemWorkspaceName({
      type: item.type,
      provider: 'gitlab',
      number: item.number,
      title: item.title
    })?.seedName ?? getLinkedWorkItemSuggestedName(item)
  )
}
export function getJiraIssueWorkspaceSeed(issue: JiraIssue): string {
  return (
    getLinkedWorkItemWorkspaceName(
      {
        type: 'issue',
        provider: 'jira',
        number: 0,
        title: `${issue.key} ${issue.title}`,
        jiraIdentifier: issue.key
      },
      getJiraIssueKeyCasingSeedOptions()
    )?.seedName ?? getLinkedWorkItemSuggestedName(issue)
  )
}
export function getItsaplanIssueWorkspaceSeed(issue: ItsaplanIssue): string {
  return (
    getLinkedWorkItemWorkspaceName({
      type: 'issue',
      provider: 'itsaplan',
      number: issue.sequenceNumber,
      title: `${issue.identifier} ${issue.title}`
    })?.seedName ?? getLinkedWorkItemSuggestedName(issue)
  )
}
/** The GitHub fan-out's repo arguments; a repo on a host known unreachable is marked, not dialled. */
export function getTaskPageGitHubRepoArgs(
  repos: readonly Repo[],
  unreachableHostIds: ReadonlySet<TaskSourceContext['hostId']>
) {
  return repos.map((repo) => {
    const sourceContext = getTaskPageRepoSourceContext(repo, 'github')
    return {
      repoId: repo.id,
      path: repo.path,
      executionHostId: repo.executionHostId,
      sourceContext,
      hostUnreachable: Boolean(sourceContext && unreachableHostIds.has(sourceContext.hostId))
    }
  })
}
export function getTaskSourceHostAvailabilityForHost(
  host: ExecutionHostRegistryEntry | null | undefined,
  hostId: TaskSourceContext['hostId']
): TaskSourceHostAvailability | null {
  if (!host) {
    return null
  }
  if (host.kind === 'runtime') {
    if (!host.capabilities) {
      return {
        hostId,
        reason: 'checking-task-source-capability'
      }
    }
    if (!host.capabilities.includes(TASK_SOURCE_CONTEXT_RUNTIME_CAPABILITY)) {
      return {
        hostId,
        reason: 'missing-task-source-capability'
      }
    }
  }
  if (host.health === 'local' || host.health === 'available') {
    return null
  }
  return {
    hostId,
    health: host.health,
    ...(host.vmState ? { vmState: host.vmState } : {}),
    status: host.connectionStatus
  }
}
/** Projects boards have no source row: name the shared row-less host, not the selected repos. */
export function getGitHubProjectSourceSummary(
  args: {
    providerLabel: string
    hostId: TaskSourceContext['hostId']
    host: ExecutionHostRegistryEntry | null | undefined
    hostLabelById: ReadonlyMap<string, string>
  },
  t?: Translate
): TaskSourceContextSummary {
  const availability = getTaskSourceHostAvailabilityForHost(args.host, args.hostId)
  return getAccountBackedTaskSourceSummary(
    args.providerLabel,
    {
      accountLabel: null,
      accountHostId: args.hostId,
      hostLabelById: args.hostLabelById,
      // Why: boards need no task-source capability, so only host health applies.
      hostAvailability: availability && !availability.reason ? [availability] : []
    },
    t
  )
}
export function getTaskPageRepoCacheInput(repo: Repo): TaskPageRepoCacheRowInput {
  const sourceContext = getTaskPageRepoSourceContext(repo, 'github')
  return {
    ...repo,
    candidateOwner: githubCandidateOwner(repo),
    sourceCacheScope:
      sourceContext?.provider === 'github' ? getTaskSourceCacheScope(sourceContext) : null
  }
}

// Why: opaque sticky headers and a padding-gap cover prevent vertical and horizontal bleed.
export const GITHUB_TASK_STICKY_ID_HEADER_CLASS = cn(
  // Why: full-height flex keeps the sticky fill from shrinking around its label.
  'sticky left-(--rail-page-gutter) z-30 flex items-center before:absolute before:left-[calc(-1*var(--rail-page-gutter))] before:top-0 before:bottom-0 before:w-(--rail-page-gutter) before:bg-inherit',
  GITHUB_TASK_HEADER_SURFACE_CLASS
)
export const GITHUB_TASK_STICKY_TITLE_HEADER_CLASS = cn(
  'sticky left-[calc(var(--rail-page-gutter)+80px)] z-30 flex items-center border-r border-border/40 before:absolute before:-left-2 before:top-0 before:bottom-0 before:w-2 before:bg-inherit',
  GITHUB_TASK_HEADER_SURFACE_CLASS
)
export const GITHUB_TASK_STICKY_ID_CELL_CLASS = cn(
  'sticky left-(--rail-page-gutter) z-20 flex items-center before:absolute before:left-[calc(-1*var(--rail-page-gutter))] before:top-0 before:bottom-0 before:w-(--rail-page-gutter) before:bg-inherit',
  GITHUB_TASK_ROW_SURFACE_CLASS,
  GITHUB_TASK_ROW_HOVER_SURFACE_CLASS
)
export const GITHUB_TASK_STICKY_TITLE_CELL_CLASS = cn(
  'sticky left-[calc(var(--rail-page-gutter)+80px)] z-20 flex min-w-0 flex-col justify-center border-r border-border/40 pr-2 before:absolute before:-left-2 before:top-0 before:bottom-0 before:w-2 before:bg-inherit',
  GITHUB_TASK_ROW_SURFACE_CLASS,
  GITHUB_TASK_ROW_HOVER_SURFACE_CLASS
)
export function formatRelativeTime(input: string): string {
  return formatUiRelativeTimeFromDate(input)
}
