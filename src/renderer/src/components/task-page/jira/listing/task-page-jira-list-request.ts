import { appStoreActions } from '@/store/actions'
import { translate } from '@/i18n/i18n'
import type { LinkedJiraIssueRef } from '@/lib/work-items/jira/jira-issue-workspace-attachment'
import { isRuntimeProviderSearchQueryWithinLimit } from '@/runtime/issue-search/runtime-provider-search-bounds'
import type { JiraFavouriteFilter } from '#shared/jira/jira-favourite-filters'
import type { JiraInputSearchResult } from '#shared/jira/jira-issue-input-search'
import { parseJiraStatusError } from '#shared/jira/jira-status-error'
import { searchJiraPreset } from '#shared/jira/jira-preset-jql'
import {
  restrictJiraQueryToProject,
  type JiraProjectReference
} from '#shared/jira/jira-project-reference'
import type {
  JiraIssue,
  JiraIssueFilter,
  JiraProject,
  JiraSiteError
} from '#shared/jira/jira-types'
import type { TaskSourceContext } from '#shared/work-items/task-source-context'
import { JIRA_ITEM_LIMIT } from '../../task-page-source-context'
import { readLinkedJiraIssues } from './task-page-jira-linked-issues'
import type { TaskPageJiraLoadError } from './task-page-jira-load-state'
import { searchScopedTaskPageJiraIssues } from './task-page-jira-scoped-search'

type TaskPageJiraListRequest = {
  /** Set when only issues linked to a workspace are shown. */
  linkedRefs: readonly LinkedJiraIssueRef[] | null
  /** The favourite's JQL, a saved filter's JQL or the user's own input, trimmed. */
  query: string
  favourite: JiraFavouriteFilter | null
  isSavedJql: boolean
  /** Without a query: the preset, narrowed to the picked statuses. */
  preset: JiraIssueFilter
  statuses: string[]
  /** Narrows a query as well as a preset. */
  currentSprint: boolean
  projectFilter: JiraProjectReference | null
  /** Where to look up a bare issue number without a project filter; null for other queries. */
  keyLookupProjects: readonly JiraProject[] | null
  selectedSiteId: string | null
  sourceContext: TaskSourceContext | null
  force: boolean
  onQueryTooLong: () => void
  /** Collects, by site id, the sites missing from the issues. */
  siteErrors: Map<string, JiraSiteError>
}

type TaskPageJiraListResult = JiraInputSearchResult & { error: TaskPageJiraLoadError | null }

function favouriteSiteMismatch(request: TaskPageJiraListRequest): boolean {
  const { favourite, projectFilter, selectedSiteId, sourceContext } = request
  return (
    favourite !== null &&
    (!sourceContext ||
      selectedSiteId !== favourite.siteId ||
      (projectFilter !== null && projectFilter.siteId !== favourite.siteId))
  )
}

function collectSiteErrors(request: TaskPageJiraListRequest, isKeyLookup = false) {
  return (errors: JiraSiteError[]): void => {
    for (const error of errors) {
      // A site answers 400 when a key made from the search text isn't one of its issues.
      if (!isKeyLookup || parseJiraStatusError(error.message)?.code !== 400) {
        request.siteErrors.set(error.siteId, error)
      }
    }
  }
}

async function searchJql(
  request: TaskPageJiraListRequest,
  jql: string,
  lookupSiteId?: string,
  isKeyLookup?: boolean
): Promise<JiraIssue[]> {
  if (favouriteSiteMismatch(request)) {
    throw new Error(
      translate(
        'jira.favourites.siteMismatch',
        'Choose a project from the favourite’s Jira site, or clear the project filter.'
      )
    )
  }
  if (!isRuntimeProviderSearchQueryWithinLimit(jql)) {
    request.onQueryTooLong()
    throw new Error('Query exceeds the request limit.')
  }
  const siteId = (request.favourite ?? request.projectFilter)?.siteId ?? lookupSiteId
  return appStoreActions.searchJiraIssues(jql, JIRA_ITEM_LIMIT, {
    sourceContext: request.sourceContext,
    ...(siteId === undefined ? {} : { siteId }),
    force: request.force,
    onSiteErrors: collectSiteErrors(request, isKeyLookup)
  })
}

/** Reads the issues for the list: the first case that applies wins. */
export function loadTaskPageJiraIssues(
  request: TaskPageJiraListRequest
): Promise<TaskPageJiraListResult> {
  const { preset, statuses, currentSprint, projectFilter, sourceContext, force } = request

  if (request.linkedRefs) {
    return readLinkedJiraIssues(
      request.linkedRefs,
      appStoreActions.searchJiraIssues,
      sourceContext,
      force
    )
  }

  if (request.query) {
    return searchScopedTaskPageJiraIssues(
      request.query,
      (jql, siteId, isKeyLookup) => searchJql(request, jql, siteId, isKeyLookup),
      request.favourite || request.isSavedJql ? 'jql' : 'input',
      currentSprint,
      projectFilter,
      request.keyLookupProjects,
      request.selectedSiteId,
      JIRA_ITEM_LIMIT
    ).then((result) => ({ ...result, error: null }))
  }

  if (projectFilter) {
    // Why: site authType is optional from older runtimes, so this path can't tell Server from
    // Cloud and retries on any statusCategory rejection; harmless since Cloud never rejects it.
    return searchJiraPreset(preset, { statuses, currentSprint }, (jql) =>
      searchJql(request, restrictJiraQueryToProject(jql, projectFilter))
    ).then((issues) => ({ issues, jqlRejection: null, error: null }))
  }

  const filters = {
    ...(statuses.length > 0 ? { statuses } : {}),
    ...(currentSprint ? { currentSprint } : {})
  }
  return appStoreActions
    .listJiraIssues(preset, JIRA_ITEM_LIMIT, {
      sourceContext,
      force,
      onSiteErrors: collectSiteErrors(request),
      ...(statuses.length > 0 || currentSprint ? { filters } : {})
    })
    .then((issues) => ({ issues, jqlRejection: null, error: null }))
}
