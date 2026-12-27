import type {
  LinearComment,
  LinearIssue,
  LinearIssueChildSummary
} from '#shared/linear/issue-types'
import { claudeLinearError } from '#shared/linear/claude-linear-errors'
import type { LinearWorkspace } from '#shared/linear/workspace-types'
import { isPlainRecord, asPlainRecord } from '#shared/validation/plain-record'

// Linear's own defaults: its MCP server names a status and its type but not its color.
const STATE_COLORS: Record<string, string> = {
  triage: '#f2994a',
  backlog: '#bec2c8',
  unstarted: '#e2e2e2',
  started: '#f2c94c',
  completed: '#5e6ad2',
  canceled: '#95a2b3',
  duplicate: '#95a2b3'
}
// Linear stores a T-shirt size as points but names only the size here.
const SIZE_POINTS: Record<string, number> = { XS: 1, S: 2, M: 3, L: 5, XL: 8, XXL: 13, XXXL: 21 }
export const CLAUDE_LINEAR_PRIORITIES = ['No priority', 'Urgent', 'High', 'Medium', 'Low']

export const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value ? value : undefined

export const records = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value) ? value.filter(isPlainRecord) : []

export const nestedRecords = (value: unknown): Record<string, unknown>[] =>
  records(Array.isArray(value) ? value : asPlainRecord(value)?.items)

export const priorityNumber = (value: unknown): number =>
  Math.max(
    0,
    CLAUDE_LINEAR_PRIORITIES.findIndex((name) => name.toLowerCase() === text(value)?.toLowerCase())
  )

export function httpsUrl(value: unknown): string | undefined {
  const url = text(value)
  return url && URL.canParse(url) && new URL(url).protocol === 'https:' ? url : undefined
}

export function hexColor(value: unknown): string | undefined {
  const color = text(value)
  return color && /^#[0-9a-f]{6}$/i.test(color) ? color : undefined
}

export const stateColor = (type: string): string =>
  Object.hasOwn(STATE_COLORS, type) ? STATE_COLORS[type] : STATE_COLORS.backlog

export function timestamp(value: unknown): string | undefined {
  const at = text(value)
  return at && !Number.isNaN(Date.parse(at)) ? at : undefined
}

function toolErrorText(content: string): string {
  try {
    const error = asPlainRecord(JSON.parse(content))
    return text(error?.message) ?? text(error?.error) ?? content
  } catch {
    return content
  }
}

export function unwrapMcpToolResult(result: unknown): Record<string, unknown> {
  const reply = asPlainRecord(result)
  const content = records(reply?.content)
    .map((block) => (block.type === 'text' ? (text(block.text) ?? '') : ''))
    .join('')
  if (reply?.isError) {
    throw new Error(`the Linear MCP tool failed: ${toolErrorText(content).slice(0, 200)}`)
  }
  const structured = asPlainRecord(reply?.structuredContent)
  if (structured) {
    return structured
  }
  const parsed = asPlainRecord(JSON.parse(content))
  if (!parsed) {
    throw new Error('the Linear MCP tool returned no JSON object')
  }
  return parsed
}

export function parseClaudeLinearViewer(result: unknown): {
  id: string
  workspace: LinearWorkspace
} {
  const user = asPlainRecord(asPlainRecord(result)?.user)
  const organization = asPlainRecord(user?.organization)
  const id = text(user?.id)
  const organizationId = text(organization?.id)
  const organizationName = text(organization?.name)
  if (!id || !organizationId || !organizationName) {
    throw claudeLinearError('linear.claudeFailed')
  }
  return {
    id,
    workspace: {
      id: organizationId,
      organizationId,
      organizationName,
      organizationUrlKey: text(organization?.slug),
      displayName: text(user?.displayName) ?? organizationName,
      email: text(user?.email) ?? null,
      viaClaude: true
    }
  }
}

function parseState(row: Record<string, unknown>): LinearIssue['state'] {
  const type = text(row.statusType) ?? 'backlog'
  return {
    name: text(row.status) ?? type,
    type,
    color: stateColor(type)
  }
}

function parseChild(row: Record<string, unknown>): LinearIssueChildSummary[] {
  const id = text(row.id)
  const identifier = text(row.identifier)
  const url = httpsUrl(row.url)
  return id && identifier && url
    ? [{ id, identifier, url, title: text(row.title) ?? identifier, state: parseState(row) }]
    : []
}

export function parseClaudeLinearIssue(
  row: Record<string, unknown>,
  workspace: LinearWorkspace
): LinearIssue[] {
  const [summary] = parseChild(row)
  const team = asPlainRecord(row.team)
  const teamId = text(team?.id)
  const updatedAt = timestamp(row.updatedAt)
  if (!summary || !teamId || !updatedAt) {
    return []
  }
  const project = asPlainRecord(row.project)
  const projectId = text(project?.id)
  const assignee = asPlainRecord(row.assignee)
  const assigneeId = text(assignee?.id)
  const labels = nestedRecords(row.labels).filter((label) => text(label.id) && text(label.name))
  const size = String(row.estimate)
  const estimate = SIZE_POINTS[size.toUpperCase()] ?? Number.parseFloat(size)
  const subIssues = asPlainRecord(row.subIssues)
  return [
    {
      ...summary,
      state: parseState(row),
      viaClaude: true,
      readOnly: true,
      workspaceId: workspace.id,
      workspaceName: workspace.organizationName,
      branchName: text(row.gitBranchName),
      description: text(row.description),
      team: {
        id: teamId,
        name: text(team?.name) ?? '',
        key: text(team?.key) ?? ''
      },
      ...(projectId ? { project: { id: projectId, name: text(project?.name) ?? '' } } : {}),
      ...(subIssues ? { subIssues: records(subIssues.items).flatMap(parseChild) } : {}),
      labels: labels.map(({ name }) => String(name)),
      labelIds: labels.map(({ id }) => String(id)),
      ...(assigneeId
        ? {
            assignee: {
              id: assigneeId,
              displayName: text(assignee?.displayName) ?? text(assignee?.name) ?? ''
            }
          }
        : {}),
      estimate: Number.isFinite(estimate) ? estimate : null,
      priority: priorityNumber(row.priority),
      dueDate: timestamp(row.dueDate) ?? null,
      createdAt: timestamp(row.createdAt),
      updatedAt
    }
  ]
}

export type ClaudeLinearPage<T> = { items: T[]; rowCount: number; hasMore: boolean }

/** Drops rows Orca cannot use, but a reply with none usable is a failure, never an empty list. */
export function parseClaudeLinearPage<T>(
  result: unknown,
  key: string,
  parseRow: (row: Record<string, unknown>) => T[],
  window: { skip: number; limit: number } = { skip: 0, limit: Number.POSITIVE_INFINITY }
): ClaudeLinearPage<T> {
  const reply = asPlainRecord(result)
  const rows = reply?.[key]
  const items = records(rows).flatMap(parseRow)
  if (!Array.isArray(rows) || (rows.length > 0 && items.length === 0)) {
    throw claudeLinearError('linear.claudeFailed')
  }
  if (items.length < rows.length) {
    console.warn(`[linear] dropped ${rows.length - items.length} unusable rows from ${key}`)
  }
  // Project lists give a total instead of `hasMore`; with neither, a full page may not be the last.
  const hasMore = asPlainRecord(reply?.page)?.hasMore
  const total = reply?.totalCount
  return {
    items,
    rowCount: rows.length,
    hasMore:
      typeof hasMore === 'boolean'
        ? hasMore
        : typeof total === 'number'
          ? total > window.skip + rows.length
          : rows.length >= window.limit
  }
}

export function parseClaudeLinearComments(result: unknown): LinearComment[] {
  const [issue] = records(asPlainRecord(result)?.entities)
  const comments = asPlainRecord(issue?.comments)?.items
  if (!Array.isArray(comments)) {
    throw claudeLinearError('linear.claudeFailed')
  }
  return records(comments)
    .flatMap((comment) => [comment, ...records(comment.replies)])
    .flatMap((row): LinearComment[] => {
      const id = text(row.id)
      const createdAt = timestamp(row.createdAt)
      // `authorName` is set only for comments from outside the workspace.
      const author = text(asPlainRecord(row.author)?.name) ?? text(row.authorName)
      return id && createdAt
        ? [
            {
              id,
              createdAt,
              body: text(row.body) ?? '',
              ...(author ? { user: { displayName: author } } : {})
            }
          ]
        : []
    })
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
}
