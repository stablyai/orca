/**
 * Local patch (item 188): built-in Matter task source.
 * Stage 1 reads list/get/activity/projects/members; stage 2 writes create/update/content/status/assignees
 * under Matter's own `baseRev`/`baseContentRev` optimistic concurrency.
 */
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import {
  taskProviderFailure,
  type TaskProviderErrorCode
} from '#shared/work-items/task-provider-failure'
import {
  isMatterIssueStatus,
  type MatterIssue,
  type MatterIssueActivityPage,
  type MatterMember,
  type MatterProject
} from '#shared/matter/matter-types'
import { normalizeMatterBaseUrl } from '#shared/matter/matter-issue-url'
import { isPlainRecord } from '#shared/validation/plain-record'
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

export type MatterMemberListResult = { ok: true; members: MatterMember[] } | MatterFailure

export type MatterIssueMutationResult = { ok: true; issue: MatterIssue } | MatterFailure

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
    return taskProviderFailure(matterErrorCode(error.code), error.message)
  }
  return taskProviderFailure(
    'matter.requestFailed',
    error instanceof Error ? error.message : 'Matter request failed.'
  )
}

function matterErrorCode(code: string): TaskProviderErrorCode {
  if (/conflict/i.test(code)) {
    return 'matter.conflict'
  }
  if (/unauthorized|forbidden/i.test(code)) {
    return 'matter.notAuthorized'
  }
  return 'matter.requestFailed'
}

/** Matter member DTOs -> the directory shape the renderer shows in assignee pickers. */
function mapMatterMembers(rawMembers: unknown[]): MatterMember[] {
  const members: MatterMember[] = []
  for (const member of rawMembers) {
    if (!isPlainRecord(member)) {
      continue
    }
    const id = typeof member.userId === 'string' ? member.userId : ''
    const name =
      typeof member.name === 'string' && member.name.trim()
        ? member.name
        : typeof member.email === 'string'
          ? member.email
          : id
    if (!id) {
      continue
    }
    members.push({
      id,
      name,
      ...(typeof member.email === 'string' ? { email: member.email } : {})
    })
  }
  return members.sort((a, b) => a.name.localeCompare(b.name))
}

/** Read one issue back after a mutation, folding the `setAssignees` answer (which only returns ids). */
async function mapMutationIssue(
  client: MatterClient,
  rawIssue: unknown,
  memberNames?: ReadonlyMap<string, string>
): Promise<MatterIssue> {
  const issue = mapMatterIssue(rawIssue, { baseUrl: client.baseUrl, memberNames })
  if (typeof issue.id === 'string' && issue.id) {
    try {
      const detail = await client.getIssue(issue.id)
      if (Array.isArray(detail.assignees)) {
        issue.assignees = detail.assignees.filter((id): id is string => typeof id === 'string')
        if (memberNames) {
          const names = issue.assignees.flatMap((id) => {
            const name = memberNames.get(id)
            return name ? [name] : []
          })
          if (names.length > 0) {
            issue.assigneeNames = names
          }
        }
      }
    } catch {
      // The mutation already succeeded; a detail re-read failure leaves the DTO's own fields.
    }
  }
  return issue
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

/** List workspace members for assignee pickers and name resolution. */
export async function listMatterMembers(
  settings: Partial<MatterTask>
): Promise<MatterMemberListResult> {
  const client = clientFor(settings)
  if (isFailure(client)) {
    return client
  }
  try {
    return { ok: true, members: mapMatterMembers(await client.listMembers()) }
  } catch (error) {
    return failureFromError(error)
  }
}

/** Create an issue; `requestId` is Matter's idempotency key so a retry returns the first issue. */
export async function createMatterIssue(
  settings: Partial<MatterTask>,
  input: {
    requestId: string
    title: string
    issueType: string
    projectId?: string | null
    md?: string | null
    priority?: string | null
    areas?: string[]
    labels?: string[]
    assignees?: string[]
  }
): Promise<MatterIssueMutationResult> {
  const client = clientFor(settings)
  if (isFailure(client)) {
    return client
  }
  const title = input.title.trim()
  const issueType = input.issueType.trim()
  if (!title) {
    return taskProviderFailure('matter.requestFailed', 'Title is required.')
  }
  if (!issueType) {
    return taskProviderFailure('matter.requestFailed', 'Issue type is required.')
  }
  if (!input.requestId.trim()) {
    return taskProviderFailure('matter.requestFailed', 'Missing request id.')
  }
  try {
    const members = await client.listMembers().catch(() => [])
    const raw = await client.createIssue({
      requestId: input.requestId.trim(),
      title,
      issueType,
      ...(input.projectId ? { projectId: input.projectId } : {}),
      ...(input.md ? { md: input.md } : {}),
      ...(input.priority ? { priority: input.priority } : {}),
      ...(input.areas !== undefined ? { areas: input.areas } : {}),
      ...(input.labels !== undefined ? { labels: input.labels } : {}),
      ...(input.assignees !== undefined ? { assignees: input.assignees } : {})
    })
    const issue = await mapMutationIssue(client, raw, memberNameMap(members))
    return { ok: true, issue }
  } catch (error) {
    return failureFromError(error)
  }
}

/** Update issue metadata under `baseRev`; a stale rev returns `matter.conflict` without overwriting. */
export async function updateMatterIssue(
  settings: Partial<MatterTask>,
  input: {
    issueId: string
    baseRev: number
    patch: {
      title?: string
      issueType?: string
      priority?: string | null
      areas?: string[]
      labels?: string[]
      startDate?: string | null
      dueDate?: string | null
    }
  }
): Promise<MatterIssueMutationResult> {
  const client = clientFor(settings)
  if (isFailure(client)) {
    return client
  }
  if (!Number.isFinite(input.baseRev) || input.baseRev < 0) {
    return taskProviderFailure('matter.conflict', 'Missing base revision; reopen the issue.')
  }
  const patch = { ...input.patch }
  if (patch.title !== undefined) {
    patch.title = patch.title.trim()
    if (!patch.title) {
      return taskProviderFailure('matter.requestFailed', 'Title is required.')
    }
  }
  try {
    const members = await client.listMembers().catch(() => [])
    const raw = await client.updateIssue({
      issueId: input.issueId,
      baseRev: input.baseRev,
      patch
    })
    const issue = await mapMutationIssue(client, raw, memberNameMap(members))
    return { ok: true, issue }
  } catch (error) {
    return failureFromError(error)
  }
}

/** Update the Markdown body under `baseContentRev`; a stale contentRev returns `matter.conflict`. */
export async function updateMatterIssueContent(
  settings: Partial<MatterTask>,
  input: { issueId: string; baseContentRev: number; md: string }
): Promise<MatterIssueMutationResult> {
  const client = clientFor(settings)
  if (isFailure(client)) {
    return client
  }
  if (!Number.isFinite(input.baseContentRev) || input.baseContentRev < 0) {
    return taskProviderFailure(
      'matter.conflict',
      'Missing base content revision; reopen the issue.'
    )
  }
  try {
    const members = await client.listMembers().catch(() => [])
    const raw = await client.updateContent({
      issueId: input.issueId,
      baseContentRev: input.baseContentRev,
      md: input.md
    })
    const issue = await mapMutationIssue(client, raw, memberNameMap(members))
    return { ok: true, issue }
  } catch (error) {
    return failureFromError(error)
  }
}

/** Set status under `baseRev`; Matter's close gate is surfaced as a failure message. */
export async function setMatterIssueStatus(
  settings: Partial<MatterTask>,
  input: { issueId: string; baseRev: number; status: string; noDeliverableReason?: string }
): Promise<MatterIssueMutationResult> {
  const client = clientFor(settings)
  if (isFailure(client)) {
    return client
  }
  if (!isMatterIssueStatus(input.status)) {
    return taskProviderFailure('matter.requestFailed', `Unknown Matter status: ${input.status}`)
  }
  if (!Number.isFinite(input.baseRev) || input.baseRev < 0) {
    return taskProviderFailure('matter.conflict', 'Missing base revision; reopen the issue.')
  }
  try {
    const members = await client.listMembers().catch(() => [])
    const raw = await client.setStatus({
      issueId: input.issueId,
      baseRev: input.baseRev,
      status: input.status,
      ...(input.noDeliverableReason ? { noDeliverableReason: input.noDeliverableReason } : {})
    })
    const issue = await mapMutationIssue(client, raw, memberNameMap(members))
    return { ok: true, issue }
  } catch (error) {
    return failureFromError(error)
  }
}

/** Replace the assignee set; Matter does not bump `rev` for this, so no base revision is sent. */
export async function setMatterIssueAssignees(
  settings: Partial<MatterTask>,
  input: { issueId: string; memberIds: string[] }
): Promise<MatterIssueMutationResult> {
  const client = clientFor(settings)
  if (isFailure(client)) {
    return client
  }
  try {
    const members = await client.listMembers().catch(() => [])
    // Keep the pre-write detail so a failed post-write re-read still returns a complete issue.
    const before = await client.getIssue(input.issueId).catch(() => null)
    const memberIds = await client.setAssignees({
      issueId: input.issueId,
      memberIds: input.memberIds.filter((id) => typeof id === 'string' && id.trim().length > 0)
    })
    const memberNames = memberNameMap(members)
    // The write already succeeded; a failed detail re-read must not report it as failed.
    const detail = (await client.getIssue(input.issueId).catch(() => null)) ?? before
    const issue = detail
      ? mapMatterIssue(detail.issue, { baseUrl: client.baseUrl, memberNames })
      : mapMatterIssue({ id: input.issueId }, { baseUrl: client.baseUrl, memberNames })
    issue.assignees = memberIds
    issue.assigneeNames = memberIds.flatMap((id) => {
      const name = memberNames.get(id)
      return name ? [name] : []
    })
    return { ok: true, issue }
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
