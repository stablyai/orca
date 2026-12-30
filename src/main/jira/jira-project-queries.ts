import type { JiraProject, JiraSiteSelection } from '#shared/jira/jira-types'
import { acquire, release } from './request-queue'
import { apiBasePath, jiraRequest, type JiraClientForSite } from './authenticated-request'
import { clearToken, getClients, isAuthError } from './client'
import { mapProject } from './jira-issue-mapping'
import {
  asFiniteNumber,
  fetchPagedRecords,
  type JiraPagedResponse,
  type JiraPageRequest,
  type JiraRecord
} from './jira-record-pages'
import {
  requireStrictJiraSite,
  shouldSurfaceSiteFailure,
  withJiraDeadline,
  type JiraIssueSearchFailure
} from './jira-read-failure'

// Below the 30 s RPC limit, so one stalled site cannot cost a paired host the other sites' projects.
const CLOUD_PROJECT_PAGE_TIMEOUT_MS = 25_000
// Server/DC sends every project in one response, so a slow site gets longer.
const SERVER_PROJECT_LIST_TIMEOUT_MS = 60_000

function cloudProjectSearchPath(startAt: number, maxResults: number): string {
  const params = new URLSearchParams({ maxResults: String(maxResults), startAt: String(startAt) })
  return `/rest/api/3/project/search?${params.toString()}`
}

// Reads one Cloud project page; `complete` only when Jira reports no projects beyond it.
export async function readFirstCloudProjectPage(
  entry: JiraClientForSite,
  pageSize: number,
  signal: AbortSignal
): Promise<{ projects: JiraProject[]; complete: boolean }> {
  const response = await jiraRequest<JiraPagedResponse<JiraRecord>>(
    entry,
    cloudProjectSearchPath(0, pageSize),
    { signal }
  )
  if (!Array.isArray(response.values)) {
    throw new Error('Jira returned an invalid project page.')
  }
  const total = asFiniteNumber(response.total)
  const complete =
    response.isLast !== false &&
    (total === null ? response.isLast === true : response.values.length >= total)
  return { projects: response.values.map((project) => mapProject(project, entry.site)), complete }
}

export async function readProjectsForClient(
  entry: JiraClientForSite,
  requestPage: JiraPageRequest,
  requireComplete = false
): Promise<JiraProject[]> {
  // Server/DC exposes the complete array through the classic project resource.
  const projects =
    entry.site.authType === 'server'
      ? await requestPage<JiraRecord[]>(`${apiBasePath(entry.site)}/project`)
      : await fetchPagedRecords(entry, 'values', cloudProjectSearchPath, 100, {
          requestPage,
          requireComplete
        })
  return projects.map((project) => mapProject(project, entry.site))
}

/** Holds a shared slot for one request only, so a long project list cannot hold up other reads. */
async function requestProjectPage<T>(entry: JiraClientForSite, path: string): Promise<T> {
  await acquire()
  try {
    return await withJiraDeadline(
      undefined,
      entry.site.authType === 'server'
        ? SERVER_PROJECT_LIST_TIMEOUT_MS
        : CLOUD_PROJECT_PAGE_TIMEOUT_MS,
      (signal) => jiraRequest<T>(entry, path, { signal })
    )
  } finally {
    release()
  }
}

export async function listProjects(
  siteId?: JiraSiteSelection | null,
  strict = false
): Promise<JiraProject[]> {
  const entries = await getClients(siteId)
  requireStrictJiraSite(entries, siteId, strict)
  if (entries.length === 0) {
    return []
  }
  const failures: JiraIssueSearchFailure[] = []
  const results = await Promise.all(
    entries.map(async (entry) => {
      try {
        return await readProjectsForClient(entry, (path) => requestProjectPage(entry, path))
      } catch (error) {
        const auth = isAuthError(error)
        if (auth) {
          await clearToken(entry)
          if (shouldSurfaceSiteFailure(siteId, entries.length)) {
            throw error
          }
        } else {
          console.warn('[jira] listProjects failed:', error)
        }
        if (strict) {
          throw error
        }
        failures.push({ error, auth })
        return []
      }
    })
  )
  if (failures.length === entries.length) {
    throw (failures.find((failure) => !failure.auth) ?? failures[0]).error
  }
  return results.flat().sort((a, b) => a.name.localeCompare(b.name))
}
