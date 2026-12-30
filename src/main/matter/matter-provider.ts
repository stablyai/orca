/**
 * Local patch (item 188): built-in Matter task source (read-only, stage 1).
 * Resolves settings, calls the Matter HTTP service, and maps results to shared task-source shapes.
 */
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import {
  taskProviderFailure,
  type TaskProviderErrorCode
} from '#shared/work-items/task-provider-failure'
import type {
  MatterIssue,
  MatterIssueActivityPage,
  MatterProject
} from '#shared/matter/matter-types'
import { normalizeMatterBaseUrl } from '#shared/matter/matter-issue-url'
import { MatterClient, MatterRemoteError } from './matter-client'
import {
  mapMatterActivity,
  mapMatterIssue,
  mapMatterProject,
  memberNameMap
} from './matter-dto-mapper'

type MatterTask = Pick<GlobalSettings, 'matterBaseUrl' | 'matterToken'>

export type MatterFailure = ReturnType<typeof taskProviderFailure>

export type MatterIssueListResult =
  | { ok: true; issues: MatterIssue[]; hasMore: boolean; nextCursor: string | null }
  | MatterFailure

export type MatterIssueDetailResult =
  | { ok: true; issue: MatterIssue; activity: MatterIssueActivityPage }
  | MatterFailure

export type MatterProjectListResult = { ok: true; projects: MatterProject[] } | MatterFailure

const MAX_ISSUE_PAGE = 100

function clientFor(
  settings: Partial<MatterTask>,
  timeoutMs?: number
): MatterClient | MatterFailure {
  const baseUrl = normalizeMatterBaseUrl(settings.matterBaseUrl)
  const token = settings.matterToken?.trim()
  if (!baseUrl) {
    return taskProviderFailure(
      'matter.notConfigured',
      'Set the Matter base URL in Settings > Tasks.'
    )
  }
  if (!token) {
    return taskProviderFailure(
      'matter.notConfigured',
      'Set a Matter personal access token in Settings > Tasks.'
    )
  }
  return new MatterClient({ baseUrl, token, ...(timeoutMs ? { timeoutMs } : {}) })
}

function failureFromError(error: unknown): MatterFailure {
  if (error instanceof MatterRemoteError) {
    const code: TaskProviderErrorCode = /unauthorized|forbidden/i.test(error.code)
      ? 'matter.notAuthorized'
      : 'matter.requestFailed'
    return taskProviderFailure(code, error.message)
  }
  return taskProviderFailure(
    'matter.requestFailed',
    error instanceof Error ? error.message : 'Matter request failed.'
  )
}

function isFailure(value: MatterClient | MatterFailure): value is MatterFailure {
  return 'ok' in value && value.ok === false
}

function matchesSearch(issue: MatterIssue, needle: string): boolean {
  if (!needle) {
    return true
  }
  const haystack = [
    issue.id,
    issue.title,
    issue.status,
    issue.issueType,
    ...issue.labels,
    ...issue.areas
  ]
    .join('\n')
    .toLowerCase()
  return haystack.includes(needle)
}

function parseCursor(cursor: string | undefined): number {
  if (!cursor) {
    return 0
  }
  const parsed = Number(cursor)
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : 0
}

/** List issues for the Matter project, narrowed by search text and sliced into pages host-side. */
export async function listMatterIssues(
  settings: Partial<MatterTask>,
  args: {
    projectId?: string | null
    search?: string | null
    limit?: number
    cursor?: string | null
  } = {}
): Promise<MatterIssueListResult> {
  const client = clientFor(settings)
  if (isFailure(client)) {
    return client
  }
  try {
    const listArgs = args.projectId ? { projectId: args.projectId } : {}
    const [list, members] = await Promise.all([
      client.listIssues(listArgs),
      client.listMembers().catch(() => [])
    ])
    const memberNames = memberNameMap(members)
    const needle = args.search?.trim().toLowerCase() ?? ''
    const mapped = list.issues
      .map((raw) => mapMatterIssue(raw, { baseUrl: client.baseUrl, memberNames }))
      .filter((issue) => matchesSearch(issue, needle))
      .sort((a, b) => b.updatedAt - a.updatedAt)
    const limit = Math.min(Math.max(1, Math.floor(args.limit ?? 50)), MAX_ISSUE_PAGE)
    const offset = parseCursor(args.cursor ?? undefined)
    const page = mapped.slice(offset, offset + limit)
    const hasMore = offset + page.length < mapped.length
    return {
      ok: true,
      issues: page,
      hasMore,
      nextCursor: hasMore ? String(offset + page.length) : null
    }
  } catch (error) {
    return failureFromError(error)
  }
}

/** Read one Matter issue with its assignee names and, when asked, its timeline page. */
export async function getMatterIssue(
  settings: Partial<MatterTask>,
  issueId: string,
  options: { includeActivity?: boolean } = {}
): Promise<MatterIssueDetailResult> {
  const client = clientFor(settings)
  if (isFailure(client)) {
    return client
  }
  try {
    const [detail, members, activity] = await Promise.all([
      client.getIssue(issueId),
      client.listMembers().catch(() => []),
      options.includeActivity === false
        ? Promise.resolve<MatterIssueActivityPage>({ items: [] })
        : client
            .getIssueActivity(issueId, { limit: 50 })
            .catch((): MatterIssueActivityPage => ({ items: [] }))
    ])
    const raw = detail.issue
    if (!raw || typeof raw !== 'object') {
      return taskProviderFailure('matter.requestFailed', 'Matter returned an empty issue.')
    }
    const memberNames = memberNameMap(members)
    const issue = mapMatterIssue(raw, { baseUrl: client.baseUrl, memberNames })
    if (Array.isArray(detail.assignees)) {
      issue.assignees = detail.assignees.filter((id): id is string => typeof id === 'string')
      const names = issue.assignees.flatMap((id) => {
        const name = memberNames.get(id)
        return name ? [name] : []
      })
      if (names.length > 0) {
        issue.assigneeNames = names
      }
    }
    return {
      ok: true,
      issue,
      activity: {
        items: mapMatterActivity(activity.items),
        ...(activity.nextBeforeSeq !== undefined ? { nextBeforeSeq: activity.nextBeforeSeq } : {})
      }
    }
  } catch (error) {
    return failureFromError(error)
  }
}

/** List Matter projects (PRJ) for filtering and scope. */
export async function listMatterProjects(
  settings: Partial<MatterTask>
): Promise<MatterProjectListResult> {
  const client = clientFor(settings)
  if (isFailure(client)) {
    return client
  }
  try {
    const list = await client.listProjects()
    return {
      ok: true,
      projects: list.projects
        .map((raw) => mapMatterProject(raw))
        .sort((a, b) => a.title.localeCompare(b.title))
    }
  } catch (error) {
    return failureFromError(error)
  }
}
