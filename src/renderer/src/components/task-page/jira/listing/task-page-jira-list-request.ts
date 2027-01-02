import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { translate } from '@/i18n/i18n'
import type { LinkedJiraIssueRef } from '@/lib/work-items/jira/jira-issue-workspace-attachment'
import { isRuntimeProviderSearchQueryWithinLimit } from '@/runtime/issue-search/runtime-provider-search-bounds'
import type { JiraFavouriteFilter } from '#shared/jira/jira-favourite-filters'
import type { JiraInputSearchResult } from '#shared/jira/jira-issue-input-search'
import { parseJiraStatusError } from '#shared/jira/jira-status-error'
import { errorMessage } from '#shared/errors/error-message'
import { searchJiraPreset } from '#shared/jira/jira-preset-jql'
import {
  restrictJiraQueryToProject,
  type JiraProjectReference
} from '#shared/jira/jira-project-reference'
import type {
  JiraIssue,
  JiraIssueFilter,
  JiraProject,
  JiraSite,
  JiraSiteError
} from '#shared/jira/jira-types'
import type { TaskSourceContext } from '#shared/work-items/task-source-context'
import { JIRA_ITEM_LIMIT } from '../../task-page-source-context'
import { readLinkedJiraIssues } from './task-page-jira-linked-issues'
import {
  createTaskPageJiraLoadFailureState,
  type TaskPageJiraLoadError
} from './task-page-jira-load-state'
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
  /** Gets the sites missing from the issues. */
  onSiteErrors: (errors: JiraSiteError[]) => void
}

type TaskPageJiraLoad = TaskPageJiraListRequest & {
  /** The saved sites when the load started; a later status may list others. */
  sites: readonly JiraSite[]
  /** A failed search that no site above accounts for. */
  unnamedFailure: TaskPageJiraLoadError | null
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

/** A 400 is Jira's answer to the query; anything else means the sites it covered were not read. */
function reportFailedSearch(load: TaskPageJiraLoad, siteId: string | null, error: unknown): void {
  const message = errorMessage(error)
  if (parseJiraStatusError(message)?.code === 400) {
    return
  }
  const failed = load.sites.filter((site) => siteId === 'all' || site.id === siteId)
  if (failed.length === 0) {
    load.unnamedFailure = createTaskPageJiraLoadFailureState(error).error
  }
  load.onSiteErrors(
    failed.map((site) => ({ siteId: site.id, siteHost: new URL(site.siteUrl).host, message }))
  )
}

async function searchJql(
  request: TaskPageJiraLoad,
  jql: string,
  lookupSiteId?: string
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
  try {
    return await appStoreActions.searchJiraIssues(jql, JIRA_ITEM_LIMIT, {
      sourceContext: request.sourceContext,
      ...(siteId === undefined ? {} : { siteId }),
      force: request.force,
      onSiteErrors: request.onSiteErrors
    })
  } catch (error) {
    // The search helpers drop some failures once another search found something.
    reportFailedSearch(request, siteId ?? request.selectedSiteId, error)
    throw error
  }
}

/** Reads the issues for the list: the first case that applies wins. */
export function loadTaskPageJiraIssues(
  request: TaskPageJiraListRequest
): Promise<TaskPageJiraListResult> {
  const { preset, statuses, currentSprint, projectFilter, sourceContext, force } = request
  const sites = useAppStore.getState().jiraStatus.sites ?? []
  const load: TaskPageJiraLoad = { ...request, sites, unnamedFailure: null }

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
      (jql, siteId) => searchJql(load, jql, siteId),
      request.favourite || request.isSavedJql ? 'jql' : 'input',
      currentSprint,
      projectFilter,
      request.keyLookupProjects,
      request.selectedSiteId,
      JIRA_ITEM_LIMIT
    ).then((result) => ({ ...result, error: load.unnamedFailure }))
  }

  if (projectFilter) {
    // Why: site authType is optional from older runtimes, so this path can't tell Server from
    // Cloud and retries on any statusCategory rejection; harmless since Cloud never rejects it.
    return searchJiraPreset(preset, { statuses, currentSprint }, (jql) =>
      searchJql(load, restrictJiraQueryToProject(jql, projectFilter))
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
      onSiteErrors: request.onSiteErrors,
      ...(statuses.length > 0 || currentSprint ? { filters } : {})
    })
    .then((issues) => ({ issues, jqlRejection: null, error: null }))
}
