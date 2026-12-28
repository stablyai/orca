import type { CheckStatus } from '#shared/github/pull-requests/pull-request-types'
import type { GiteaPrCheck, GiteaPrChecks } from '#shared/source-control/gitea/gitea-pr-types'
import {
  hasNextPage,
  isGiteaRequestStatus,
  requestJsonAtBase,
  requestJsonPageAtBase,
  requestJsonResponseAtBase
} from './api-request'
import { trimmedGiteaText, type RawGiteaPullRequest } from './pull-request-summary'
import {
  readGiteaPages,
  resolveGiteaPrRepo,
  type GiteaLocalGitOptions,
  type GiteaPage,
  type ResolvedGiteaPrRepo
} from './pull-request-read'

const STATUS_PAGE_SIZE = 50
const STATUS_MAX_PAGES = 10
const RUN_PAGE_SIZE = 50
const RUN_MAX_PAGES = 4
// Older servers list every task of the repo; a few pages without the head mean it has none recent.
const LEGACY_TASK_MAX_PAGES = 6
const LEGACY_TASK_QUIET_PAGES = 2
const REQUEST_TIMEOUT_MS = 10_000

type RawGiteaCommitStatusRow = {
  id?: number | null
  context?: string | null
  status?: string | null
  state?: string | null
  description?: string | null
  target_url?: string | null
  created_at?: string | null
  updated_at?: string | null
}

type RawGiteaWorkflowRun = {
  id?: number | null
  path?: string | null
  name?: string | null
  display_title?: string | null
  run_number?: number | null
  status?: string | null
  conclusion?: string | null
  html_url?: string | null
  started_at?: string | null
  completed_at?: string | null
}

type RawGiteaActionTask = {
  id?: number | null
  name?: string | null
  display_title?: string | null
  run_number?: number | null
  status?: string | null
  head_sha?: string | null
  run_started_at?: string | null
  updated_at?: string | null
}

export type GiteaPullRequestChecksArgs = {
  repoPath: string
  connectionId?: string | null
  localGitOptions?: GiteaLocalGitOptions
  number: number
  headSha?: string | null
}

type Conclusion = GiteaPrCheck['conclusion']
type Phase = GiteaPrCheck['status']

const COMPLETED_CONCLUSIONS: Record<string, Conclusion> = {
  success: 'success',
  failure: 'failure',
  cancelled: 'cancelled',
  timed_out: 'timed_out',
  neutral: 'neutral',
  skipped: 'skipped'
}

function completed(conclusion: string | null | undefined): [Phase, Conclusion] {
  const value = conclusion?.toLowerCase()
  return ['completed', (value !== undefined && COMPLETED_CONCLUSIONS[value]) || 'neutral']
}

/** A commit status row; `running` is still a pass in progress, so it stays pending. */
function statusCheck(row: RawGiteaCommitStatusRow): GiteaPrCheck {
  const value = (row.status ?? row.state ?? '').toLowerCase()
  let phase: Phase
  let conclusion: Conclusion
  switch (value) {
    case 'success':
      ;[phase, conclusion] = ['completed', 'success']
      break
    case 'failure':
    case 'error':
    case 'warning':
      ;[phase, conclusion] = ['completed', 'failure']
      break
    case 'pending':
      ;[phase, conclusion] = ['queued', 'pending']
      break
    case 'running':
      ;[phase, conclusion] = ['in_progress', 'pending']
      break
    case 'skipped':
      ;[phase, conclusion] = ['completed', 'skipped']
      break
    default:
      ;[phase, conclusion] = ['completed', 'neutral']
  }
  const done = phase === 'completed' && conclusion !== 'pending'
  return {
    id: `status:${row.id ?? row.context ?? ''}`,
    kind: 'status',
    name: row.context ?? 'status',
    status: phase,
    conclusion,
    description: trimmedGiteaText(row.description),
    url: trimmedGiteaText(row.target_url),
    startedAt: row.created_at ?? null,
    completedAt: done ? (row.updated_at ?? null) : null
  }
}

function workflowLabel(run: RawGiteaWorkflowRun): string {
  const file = run.path
    ?.split('/')
    .pop()
    ?.replace(/\.ya?ml$/i, '')
  const number = typeof run.run_number === 'number' ? ` #${run.run_number}` : ''
  return `${file || run.name || run.display_title || 'workflow'}${number}`
}

function actionCheck(run: RawGiteaWorkflowRun): GiteaPrCheck {
  const status = run.status?.toLowerCase()
  let phase: Phase
  let conclusion: Conclusion
  if (run.conclusion) {
    ;[phase, conclusion] = completed(run.conclusion)
  } else if (status === 'in_progress' || status === 'running') {
    ;[phase, conclusion] = ['in_progress', null]
  } else if (status === 'success' || status === 'failure' || status === 'skipped') {
    ;[phase, conclusion] = completed(status)
  } else if (status === 'completed') {
    ;[phase, conclusion] = ['completed', 'neutral']
  } else {
    ;[phase, conclusion] = ['queued', null]
  }
  return {
    id: `action:${run.id ?? ''}`,
    kind: 'action',
    name: workflowLabel(run),
    status: phase,
    conclusion,
    description: trimmedGiteaText(run.display_title),
    url: trimmedGiteaText(run.html_url),
    startedAt: run.started_at ?? null,
    completedAt: phase === 'completed' ? (run.completed_at ?? null) : null
  }
}

function legacyTaskCheck(task: RawGiteaActionTask, resolved: ResolvedGiteaPrRepo): GiteaPrCheck {
  const status = task.status?.toLowerCase()
  const phase: Phase =
    status === 'running'
      ? 'in_progress'
      : status === 'waiting' || status === 'blocked' || !status
        ? 'queued'
        : 'completed'
  const conclusion: Conclusion =
    phase !== 'completed'
      ? null
      : status === 'success'
        ? 'success'
        : status === 'failure'
          ? 'failure'
          : status === 'cancelled'
            ? 'cancelled'
            : status === 'skipped'
              ? 'skipped'
              : 'neutral'
  const number = typeof task.run_number === 'number' ? ` #${task.run_number}` : ''
  return {
    id: `action:${task.id ?? ''}`,
    kind: 'action',
    name: `${task.name || 'workflow'}${number}`,
    status: phase,
    conclusion,
    description: trimmedGiteaText(task.display_title),
    url:
      typeof task.run_number === 'number'
        ? `${resolved.repo.webBaseUrl.replace(/\/+$/, '')}/${resolved.repo.owner}/${resolved.repo.repo}/actions/runs/${task.run_number}`
        : null,
    startedAt: task.run_started_at ?? null,
    completedAt: phase === 'completed' ? (task.updated_at ?? null) : null
  }
}

/** `sort=highestindex` lists the newest first, so the first row of a context is its latest state. */
function latestStatusPerContext(
  rows: readonly RawGiteaCommitStatusRow[]
): RawGiteaCommitStatusRow[] {
  const seen = new Set<string>()
  const latest: RawGiteaCommitStatusRow[] = []
  for (const row of rows) {
    const context = row.context ?? ''
    if (seen.has(context)) {
      continue
    }
    seen.add(context)
    latest.push(row)
  }
  return latest
}

// Gitea returns `{ total_count, workflow_runs }` for both `/actions/runs` and `/actions/tasks`; accept bare arrays too.
function extractActionList(data: unknown): unknown[] | null {
  if (Array.isArray(data)) {
    return data
  }
  if (
    typeof data === 'object' &&
    data !== null &&
    'workflow_runs' in data &&
    Array.isArray(data.workflow_runs)
  ) {
    return data.workflow_runs
  }
  return null
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function optionalNumber(value: unknown): number | null {
  return typeof value === 'number' ? value : null
}

function optionalString(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

function parseWorkflowRun(item: unknown): RawGiteaWorkflowRun | null {
  if (!isObjectRecord(item)) {
    return null
  }
  return {
    id: optionalNumber(item.id),
    path: optionalString(item.path),
    name: optionalString(item.name),
    display_title: optionalString(item.display_title),
    run_number: optionalNumber(item.run_number),
    status: optionalString(item.status),
    conclusion: optionalString(item.conclusion),
    html_url: optionalString(item.html_url),
    started_at: optionalString(item.started_at),
    completed_at: optionalString(item.completed_at)
  }
}

function parseActionTask(item: unknown): RawGiteaActionTask | null {
  if (!isObjectRecord(item)) {
    return null
  }
  return {
    id: optionalNumber(item.id),
    name: optionalString(item.name),
    display_title: optionalString(item.display_title),
    run_number: optionalNumber(item.run_number),
    status: optionalString(item.status),
    head_sha: optionalString(item.head_sha),
    run_started_at: optionalString(item.run_started_at),
    updated_at: optionalString(item.updated_at)
  }
}

async function requestActionPage<T>(
  resolved: ResolvedGiteaPrRepo,
  path: string,
  searchParams: Record<string, string | number>,
  parseItem: (item: unknown) => T | null
): Promise<GiteaPage<T> | null> {
  const response = await requestJsonResponseAtBase<unknown>(
    resolved.apiBase,
    path,
    { searchParams, timeoutMs: REQUEST_TIMEOUT_MS },
    true
  )
  if (!response) {
    return null
  }
  const rawList = extractActionList(response.data)
  if (!rawList) {
    return null
  }
  const list: T[] = []
  for (const item of rawList) {
    const parsed = parseItem(item)
    if (parsed !== null) {
      list.push(parsed)
    }
  }
  return { list, hasMore: hasNextPage(response.headers.get('link')) }
}

async function readActionRuns(
  resolved: ResolvedGiteaPrRepo,
  headSha: string
): Promise<{ items: GiteaPrCheck[]; incomplete: boolean; unavailable: boolean }> {
  const runsPath = `/repos/${resolved.repoPath}/actions/runs`
  const readRuns = (page: number) =>
    requestActionPage(
      resolved,
      runsPath,
      {
        head_sha: headSha,
        page,
        limit: RUN_PAGE_SIZE
      },
      parseWorkflowRun
    )
  // Why the first page apart: a 404 here means the listing does not exist, which later pages can never mean.
  let first: Awaited<ReturnType<typeof readRuns>>
  try {
    first = await readRuns(1)
  } catch (error) {
    // A server too old for the runs listing, or with Actions off, answers 404; its task list may still work.
    if (isGiteaRequestStatus(error, 404)) {
      return readLegacyTasks(resolved, headSha)
    }
    const forbidden = isGiteaRequestStatus(error, 403)
    return { items: [], incomplete: !forbidden, unavailable: forbidden }
  }
  if (!first) {
    return { items: [], incomplete: true, unavailable: false }
  }
  const runs = await readGiteaPages(
    (page) => (page === 1 ? Promise.resolve(first) : readRuns(page)),
    RUN_PAGE_SIZE,
    RUN_MAX_PAGES
  )
  return {
    items: runs.items.map(actionCheck),
    incomplete: runs.incomplete,
    unavailable: false
  }
}

async function readLegacyTasks(
  resolved: ResolvedGiteaPrRepo,
  headSha: string
): Promise<{ items: GiteaPrCheck[]; incomplete: boolean; unavailable: boolean }> {
  const tasksPath = `/repos/${resolved.repoPath}/actions/tasks`
  const items: GiteaPrCheck[] = []
  let anyPageSucceeded = false
  try {
    let quietPages = 0
    for (let page = 1; page <= LEGACY_TASK_MAX_PAGES; page++) {
      const result = await requestActionPage(
        resolved,
        tasksPath,
        {
          page,
          limit: RUN_PAGE_SIZE
        },
        parseActionTask
      )
      if (!result) {
        return { items, incomplete: true, unavailable: false }
      }
      anyPageSucceeded = true
      const matching = result.list.filter((task) => task.head_sha === headSha)
      items.push(...matching.map((task) => legacyTaskCheck(task, resolved)))
      quietPages = matching.length === 0 ? quietPages + 1 : 0
      const more = result.hasMore ?? result.list.length >= RUN_PAGE_SIZE
      if (!more) {
        return { items, incomplete: false, unavailable: false }
      }
      if (quietPages >= LEGACY_TASK_QUIET_PAGES) {
        return { items, incomplete: true, unavailable: false }
      }
    }
    return { items, incomplete: true, unavailable: false }
  } catch (error) {
    if (
      !anyPageSucceeded &&
      (isGiteaRequestStatus(error, 404) || isGiteaRequestStatus(error, 403))
    ) {
      return { items, incomplete: false, unavailable: true }
    }
    return { items, incomplete: true, unavailable: false }
  }
}

function rollUp(checks: readonly GiteaPrCheck[]): {
  summary: GiteaPrChecks['summary']
  status: CheckStatus
} {
  const summary = { total: checks.length, passed: 0, failed: 0, pending: 0, neutral: 0 }
  for (const check of checks) {
    if (check.status !== 'completed' || check.conclusion === 'pending') {
      summary.pending += 1
    } else if (check.conclusion === 'success') {
      summary.passed += 1
    } else if (check.conclusion === 'failure' || check.conclusion === 'timed_out') {
      summary.failed += 1
    } else {
      summary.neutral += 1
    }
  }
  return {
    summary,
    status:
      summary.failed > 0
        ? 'failure'
        : summary.pending > 0
          ? 'pending'
          : summary.passed > 0
            ? 'success'
            : 'neutral'
  }
}

export async function getGiteaPullRequestChecks(
  args: GiteaPullRequestChecksArgs
): Promise<GiteaPrChecks | null> {
  const resolved = await resolveGiteaPrRepo(args.repoPath, args.connectionId, args.localGitOptions)
  if (!resolved) {
    return null
  }
  let headSha = trimmedGiteaText(args.headSha)
  if (!headSha) {
    const raw = await requestJsonAtBase<RawGiteaPullRequest>(
      resolved.apiBase,
      `/repos/${resolved.repoPath}/pulls/${encodeURIComponent(String(args.number))}`,
      { timeoutMs: REQUEST_TIMEOUT_MS },
      true
    )
    if (!raw) {
      return null
    }
    headSha = trimmedGiteaText(raw.head?.sha)
  }
  const empty = rollUp([])
  if (!headSha) {
    return {
      headSha: null,
      checks: [],
      summary: empty.summary,
      status: empty.status,
      incomplete: false,
      actionsUnavailable: false
    }
  }
  const commitSha = encodeURIComponent(headSha)
  const statuses = await readGiteaPages(
    (page) =>
      requestJsonPageAtBase<RawGiteaCommitStatusRow>(
        resolved.apiBase,
        `/repos/${resolved.repoPath}/commits/${commitSha}/statuses`,
        {
          searchParams: { page, limit: STATUS_PAGE_SIZE, sort: 'highestindex' },
          timeoutMs: REQUEST_TIMEOUT_MS
        },
        true
      ),
    STATUS_PAGE_SIZE,
    STATUS_MAX_PAGES
  )
  const actions = await readActionRuns(resolved, headSha)
  const checks = [...latestStatusPerContext(statuses.items).map(statusCheck), ...actions.items]
  const { summary, status } = rollUp(checks)
  return {
    headSha,
    checks,
    summary,
    status,
    incomplete: statuses.incomplete || actions.incomplete,
    actionsUnavailable: actions.unavailable
  }
}
