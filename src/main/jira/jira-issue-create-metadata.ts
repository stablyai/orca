import { requireStrictJiraSite } from './jira-read-failure'
import type {
  JiraCreateField,
  JiraIssueType,
  JiraPriority,
  JiraUser
} from '../../shared/jira/jira-types'
import { acquire, release } from './request-queue'
import { apiBasePath, jiraRequest } from './authenticated-request'
import { clearToken, getClients, isAuthError } from './client'
import {
  getCreateFieldRecords,
  mapCreateField,
  mapIssueType,
  mapPriority,
  mapUser
} from './jira-issue-mapping'
import {
  asFiniteNumber,
  fetchPagedRecords,
  shouldFetchNextPage,
  type JiraPagedResponse,
  type JiraRecord
} from './jira-record-pages'

export async function listIssueTypes(
  projectIdOrKey: string,
  siteId?: string | null,
  strict = false
): Promise<JiraIssueType[]> {
  const entries = await getClients(siteId)
  requireStrictJiraSite(entries, siteId, strict)
  const entry = entries[0]
  if (!entry) {
    return []
  }
  await acquire()
  try {
    const issueTypes = await fetchPagedRecords(entry, 'issueTypes', (startAt, maxResults) => {
      const params = new URLSearchParams({
        maxResults: String(maxResults),
        startAt: String(startAt)
      })
      // Per-project createmeta paths exist on Server/DC from Jira 8.4 onward.
      return `${apiBasePath(entry.site)}/issue/createmeta/${encodeURIComponent(
        projectIdOrKey
      )}/issuetypes?${params.toString()}`
    })
    return issueTypes.map(mapIssueType)
  } catch (error) {
    if (isAuthError(error)) {
      await clearToken(entry)
      throw error
    }
    console.warn('[jira] listIssueTypes failed:', error)
    if (strict) {
      throw error
    }
    return []
  } finally {
    release()
  }
}

export async function listCreateFields(
  projectIdOrKey: string,
  issueTypeId: string,
  siteId?: string | null,
  strict = false
): Promise<JiraCreateField[]> {
  const entries = await getClients(siteId)
  requireStrictJiraSite(entries, siteId, strict)
  const entry = entries[0]
  if (!entry) {
    return []
  }
  await acquire()
  try {
    const fields: JiraCreateField[] = []
    let startAt = 0
    const maxResults = 100
    for (let guard = 0; guard < 100; guard += 1) {
      const params = new URLSearchParams({
        maxResults: String(maxResults),
        startAt: String(startAt)
      })
      const response = await jiraRequest<JiraPagedResponse<JiraRecord>>(
        entry,
        `${apiBasePath(entry.site)}/issue/createmeta/${encodeURIComponent(
          projectIdOrKey
        )}/issuetypes/${encodeURIComponent(issueTypeId)}?${params.toString()}`
      )
      const records = getCreateFieldRecords(response)
      fields.push(
        ...records
          .map((record) => mapCreateField(record))
          .filter((field): field is JiraCreateField => field !== null)
      )
      if (!shouldFetchNextPage(response, startAt, records, maxResults)) {
        break
      }
      startAt += asFiniteNumber(response.maxResults) ?? maxResults
    }
    return fields
  } catch (error) {
    if (isAuthError(error)) {
      await clearToken(entry)
      throw error
    }
    console.warn('[jira] listCreateFields failed:', error)
    if (strict) {
      throw error
    }
    return []
  } finally {
    release()
  }
}

export async function listPriorities(
  siteId?: string | null,
  strict = false
): Promise<JiraPriority[]> {
  const entries = await getClients(siteId)
  requireStrictJiraSite(entries, siteId, strict)
  const entry = entries[0]
  if (!entry) {
    return []
  }
  await acquire()
  try {
    const response = await jiraRequest<JiraRecord[]>(entry, `${apiBasePath(entry.site)}/priority`)
    return response.map(mapPriority).filter((priority): priority is JiraPriority => !!priority)
  } catch (error) {
    if (isAuthError(error)) {
      await clearToken(entry)
      throw error
    }
    console.warn('[jira] listPriorities failed:', error)
    if (strict) {
      throw error
    }
    return []
  } finally {
    release()
  }
}

/** Create user-pickers need all users, not just assignable users; return [] if browse-users is denied. */
export async function searchUsers(query?: string, siteId?: string | null): Promise<JiraUser[]> {
  const entry = (await getClients(siteId))[0]
  if (!entry) {
    return []
  }
  const isServer = entry.site.authType === 'server'
  const params = new URLSearchParams({ maxResults: '50' })
  // Server/DC needs username and rejects an empty filter; Cloud uses query.
  params.set(isServer ? 'username' : 'query', query?.trim() || (isServer ? '.' : ''))
  await acquire()
  try {
    const response = await jiraRequest<JiraRecord[]>(
      entry,
      `${apiBasePath(entry.site)}/user/search?${params.toString()}`
    )
    return response.map(mapUser).filter((user): user is JiraUser => !!user)
  } catch (error) {
    if (isAuthError(error)) {
      await clearToken(entry)
      throw error
    }
    // Browse-users permission is optional; the dialog allows explicit known user IDs.
    console.warn('[jira] searchUsers failed:', error)
    return []
  } finally {
    release()
  }
}

async function searchAssignableUsers(
  scope: { issueKey: string } | { project: string },
  query: string | undefined,
  siteId: string | null | undefined,
  label: string,
  strict = false
): Promise<JiraUser[]> {
  const entries = await getClients(siteId)
  requireStrictJiraSite(entries, siteId, strict)
  const entry = entries[0]
  if (!entry) {
    return []
  }
  const isServer = entry.site.authType === 'server'
  const limit = 50
  const params = new URLSearchParams({ ...scope, maxResults: String(limit) })
  if (query?.trim()) {
    // Server/DC filters assignable users by `username`; `query` is Cloud-only.
    params.set(isServer ? 'username' : 'query', query.trim())
  }
  const users: JiraUser[] = []
  await acquire()
  try {
    async function appendRange(): Promise<void> {
      const response = await jiraRequest<JiraRecord[]>(
        entry,
        `${apiBasePath(entry.site)}/user/assignable/search?${params.toString()}`
      )
      for (const record of response) {
        const user = mapUser(record)
        if (user) {
          users.push(user)
          if (users.length === limit) {
            break
          }
        }
      }
    }

    await appendRange()
    // Cloud filters after selecting the range, so even an empty first range can have later matches.
    if (!isServer && users.length < limit) {
      params.set('startAt', String(limit))
      params.set('maxResults', String(1000 - limit))
      await appendRange()
    }
    return users
  } catch (error) {
    if (isAuthError(error)) {
      await clearToken(entry)
      throw error
    }
    console.warn(`[jira] ${label} failed:`, error)
    if (strict) {
      throw error
    }
    return users
  } finally {
    release()
  }
}

export async function listAssignableUsers(
  key: string,
  query?: string,
  siteId?: string | null,
  strict = false
): Promise<JiraUser[]> {
  return searchAssignableUsers({ issueKey: key }, query, siteId, 'listAssignableUsers', strict)
}

// Before creation, assignability is project-scoped because no issue key exists.
export async function listAssignableUsersForProject(
  projectIdOrKey: string,
  query?: string,
  siteId?: string | null
): Promise<JiraUser[]> {
  return searchAssignableUsers(
    { project: projectIdOrKey },
    query,
    siteId,
    'listAssignableUsersForProject'
  )
}
