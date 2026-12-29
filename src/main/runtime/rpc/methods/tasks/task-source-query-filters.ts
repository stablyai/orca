import type { TaskProvider } from '#shared/work-items/task-providers'
import type {
  UnifiedTaskItem,
  UnifiedTaskSourceReport,
  UnifiedTaskSourceStatus,
  UnifiedTaskStateFilter
} from '#shared/work-items/unified-task-item'

export type ProviderErrorLike = string | { message?: string } | undefined

const BUILTIN_META: Record<TaskProvider, { label: string; scope: 'repo' | 'account' }> = {
  github: { label: 'GitHub', scope: 'repo' },
  gitlab: { label: 'GitLab', scope: 'repo' },
  linear: { label: 'Linear', scope: 'account' },
  jira: { label: 'Jira', scope: 'account' }
}

const GITHUB_EXPLICIT_STATE_RE =
  /(?:^|\s)(?:is:(?:open|closed|merged)|state:(?:open|closed|merged|all))(?:\s|$)/i
const JIRA_ISSUE_KEY_RE = /^[A-Z][A-Z0-9_]+-\d+$/i

export function builtinReport(
  sourceId: TaskProvider,
  status: UnifiedTaskSourceStatus,
  itemCount: number,
  repoIds: string[],
  message?: string
): UnifiedTaskSourceReport {
  return {
    sourceId,
    label: BUILTIN_META[sourceId].label,
    kind: 'builtin',
    scope: BUILTIN_META[sourceId].scope,
    status,
    itemCount,
    repoIds,
    ...(message ? { message } : {})
  }
}

export { errorMessage } from '#shared/errors/error-message'

export function providerErrorText(error: ProviderErrorLike): string | null {
  if (!error) {
    return null
  }
  const text = typeof error === 'string' ? error.trim() : error.message?.trim()
  return text || null
}

export function matchesQuery(item: UnifiedTaskItem, query?: string): boolean {
  const needle = query?.trim().toLowerCase()
  if (!needle) {
    return true
  }
  return [
    item.key,
    item.title,
    item.state,
    item.author ?? '',
    item.repoName ?? '',
    ...(item.labels ?? []),
    ...(item.assignees ?? [])
  ]
    .join(' ')
    .toLowerCase()
    .includes(needle)
}

export function matchesOpenClosedState(state: string, filter: UnifiedTaskStateFilter): boolean {
  if (filter === 'all') {
    return true
  }
  const lowered = state.trim().toLowerCase()
  const isClosed =
    lowered === 'closed' ||
    lowered === 'merged' ||
    lowered === 'done' ||
    lowered === 'completed' ||
    lowered === 'canceled' ||
    lowered === 'cancelled' ||
    lowered === 'duplicate'
  return filter === 'closed' ? isClosed : !isClosed
}

export function buildGitHubSearchQueries(
  state: UnifiedTaskStateFilter,
  query?: string
): (string | undefined)[] {
  const trimmed = query?.trim() ?? ''
  if (trimmed && GITHUB_EXPLICIT_STATE_RE.test(trimmed)) {
    return [trimmed]
  }
  if (state === 'open') {
    return [trimmed ? `state:open ${trimmed}` : undefined]
  }
  if (state === 'closed') {
    // GitHub list requests exclude merged PRs from `state:closed`, so query both closed and merged.
    return [
      trimmed ? `state:closed ${trimmed}` : 'state:closed',
      trimmed ? `state:merged ${trimmed}` : 'state:merged'
    ]
  }
  return [trimmed ? `state:all ${trimmed}` : 'state:all']
}

function escapeJqlString(value: string): string {
  return value.replaceAll('\\', '\\\\').replaceAll('"', '\\"')
}

export function buildUnifiedJiraJql(state: UnifiedTaskStateFilter, query?: string): string {
  const clauses: string[] = []
  if (state === 'open') {
    clauses.push('statusCategory != Done')
  } else if (state === 'closed') {
    clauses.push('statusCategory = Done')
  }
  const trimmed = query?.trim()
  if (trimmed) {
    const escaped = escapeJqlString(trimmed)
    clauses.push(
      JIRA_ISSUE_KEY_RE.test(trimmed)
        ? `(key = "${escaped}" OR text ~ "${escaped}")`
        : `text ~ "${escaped}"`
    )
  } else if (clauses.length === 0) {
    clauses.push('updated IS NOT EMPTY')
  }
  return `${clauses.join(' AND ')} ORDER BY updated DESC`
}

export function mergeTaskSourceQueryResult<
  T extends { items: UnifiedTaskItem[]; report: UnifiedTaskSourceReport }
>(results: T[], incoming: T): void {
  const existingIndex = results.findIndex(
    (item) => item.report.sourceId === incoming.report.sourceId
  )
  if (existingIndex === -1) {
    results.push(incoming)
    return
  }
  const existing = results[existingIndex]
  if (
    existing.report.status === 'skipped' &&
    existing.items.length === 0 &&
    existing.report.repoIds.length === 0
  ) {
    results[existingIndex] = incoming
    return
  }
  const mergedItems = [...existing.items, ...incoming.items]
  const message = [existing.report.message, incoming.report.message].filter(Boolean).join('; ')
  results[existingIndex] = {
    ...existing,
    items: mergedItems,
    report: {
      ...existing.report,
      status:
        existing.report.status === 'ok' || incoming.report.status === 'ok'
          ? 'ok'
          : incoming.report.status,
      itemCount: mergedItems.length,
      repoIds: [...new Set([...existing.report.repoIds, ...incoming.report.repoIds])],
      ...(message ? { message } : {})
    }
  }
}
