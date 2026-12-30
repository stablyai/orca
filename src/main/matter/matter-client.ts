/**
 * Local patch (item 188): HTTP JSON client for the Matter service (`POST /api/<namespace>/<method>`).
 * Envelope: `{ ok: true, value }` or `{ ok: false, error: { code, message, details? } }`.
 * Stage 1 reads; stage 2 adds the issue mutations (`request`-wrapped args on the server).
 * The bearer personal access token never leaves the host.
 */
import { normalizeMatterBaseUrl } from '#shared/matter/matter-issue-url'
import { isPlainRecord } from '#shared/validation/plain-record'

export class MatterRemoteError extends Error {
  readonly code: string
  readonly details: unknown

  constructor(code: string, message: string, details?: unknown) {
    super(message)
    this.name = 'MatterRemoteError'
    this.code = code
    this.details = details
  }
}

export type MatterClientOptions = {
  baseUrl: string
  token: string
  fetch?: typeof fetch
  timeoutMs?: number
}

export type MatterErrorBody = {
  code: string
  message: string
  details?: unknown
}

type Envelope = { ok: true; value: unknown } | { ok: false; error: MatterErrorBody }

function parseEnvelope(value: unknown): Envelope | null {
  if (!isPlainRecord(value)) {
    return null
  }
  if (value.ok === true) {
    return { ok: true, value: value.value }
  }
  if (value.ok === false && isPlainRecord(value.error)) {
    const error = value.error
    if (typeof error.code === 'string' && typeof error.message === 'string') {
      return {
        ok: false,
        error: {
          code: error.code,
          message: error.message,
          ...(error.details === undefined ? {} : { details: error.details })
        }
      }
    }
  }
  return null
}

export type MatterIssueListResult = { issues: unknown[]; hasMore: boolean }
export type MatterProjectListResult = { projects: unknown[] }
export type MatterIssueDetailResult = { issue: unknown; assignees?: unknown[] }
export type MatterActivityPageResult = {
  items: unknown[]
  nextBeforeSeq?: number
}

export type MatterCreateIssueInput = {
  /** Idempotency key recorded by Matter, so a retried request returns the same issue. */
  requestId: string
  title: string
  issueType: string
  projectId?: string
  md?: string
  priority?: string | null
  areas?: string[]
  labels?: string[]
  assignees?: string[]
}

export type MatterUpdateIssueInput = {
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

export type MatterUpdateContentInput = {
  issueId: string
  baseContentRev: number
  md: string
}

export type MatterSetStatusInput = {
  issueId: string
  baseRev: number
  status: string
  noDeliverableReason?: string
}

export type MatterSetAssigneesInput = {
  issueId: string
  memberIds: string[]
}

export class MatterClient {
  readonly baseUrl: string
  private readonly token: string
  private readonly fetchImpl: typeof fetch
  private readonly timeoutMs: number

  constructor(options: MatterClientOptions) {
    const normalized = normalizeMatterBaseUrl(options.baseUrl)
    if (!normalized) {
      throw new MatterRemoteError('http/invalid-request', 'Enter a valid Matter base URL.')
    }
    this.baseUrl = normalized
    this.token = options.token
    this.fetchImpl = options.fetch ?? globalThis.fetch
    this.timeoutMs = options.timeoutMs ?? 30_000
  }

  /** Call one Matter endpoint; rejects with MatterRemoteError on transport, HTTP or envelope failures. */
  async call<T = unknown>(namespace: string, method: string, args: unknown = {}): Promise<T> {
    if (!this.token.trim()) {
      throw new MatterRemoteError(
        'identity/unauthorized',
        'No Matter personal access token is configured.'
      )
    }
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), this.timeoutMs)
    let response: Response
    try {
      response = await this.fetchImpl(`${this.baseUrl}/api/${namespace}/${method}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${this.token}`
        },
        body: JSON.stringify({ args }),
        signal: controller.signal
      })
    } catch (error) {
      clearTimeout(timer)
      throw new MatterRemoteError(
        'http/unreachable',
        error instanceof Error ? error.message : 'Could not reach the Matter service.'
      )
    }
    if (response.status === 401 || response.status === 403) {
      clearTimeout(timer)
      throw new MatterRemoteError(
        'identity/unauthorized',
        'Matter rejected the personal access token.',
        {
          status: response.status
        }
      )
    }
    let json: unknown
    try {
      // Why: keep the timeout armed until the body is read, not only through headers.
      json = await response.json()
    } catch {
      throw new MatterRemoteError(
        controller.signal.aborted ? 'http/unreachable' : 'http/invalid-response',
        controller.signal.aborted
          ? 'Matter request timed out.'
          : 'Matter returned an unreadable response.',
        {
          status: response.status
        }
      )
    } finally {
      clearTimeout(timer)
    }
    const envelope = parseEnvelope(json)
    if (!envelope) {
      throw new MatterRemoteError(
        'http/invalid-response',
        'Matter returned an unexpected response.',
        {
          status: response.status
        }
      )
    }
    if (!envelope.ok) {
      throw new MatterRemoteError(
        envelope.error.code,
        envelope.error.message,
        envelope.error.details
      )
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: callers pick T to match the endpoint they name; the envelope only proves JSON.
    return envelope.value as T
  }

  /** `matterIdentity/whoami` — validates URL + token and resolves the viewer. */
  whoami(): Promise<{ userId?: string; name?: string; email?: string; workspaceId?: string }> {
    return this.call('matterIdentity', 'whoami', {})
  }

  /** `matterIssues/list` — the endpoint returns the workspace's issues in creation order (no server cursor today). */
  async listIssues(
    args: { projectId?: string; milestoneId?: string } = {}
  ): Promise<MatterIssueListResult> {
    const options: Record<string, string> = {}
    if (args.projectId) {
      options.projectId = args.projectId
    }
    if (args.milestoneId) {
      options.milestoneId = args.milestoneId
    }
    const value = await this.call<unknown>('matterIssues', 'list', { options })
    return { issues: Array.isArray(value) ? value : [], hasMore: false }
  }

  /** `matterIssues/get` — returns `{ issue, assignees, links }`. */
  async getIssue(issueId: string): Promise<MatterIssueDetailResult> {
    const value = await this.call<unknown>('matterIssues', 'get', { issueId })
    if (!isPlainRecord(value)) {
      throw new MatterRemoteError('http/invalid-response', 'Matter returned an empty issue.')
    }
    return {
      issue: value.issue,
      ...(Array.isArray(value.assignees) ? { assignees: value.assignees } : {})
    }
  }

  /** `matterIssues/getActivity` — newest first, `beforeSeq` pages older items. */
  async getIssueActivity(
    issueId: string,
    options: { limit?: number; beforeSeq?: number } = {}
  ): Promise<MatterActivityPageResult> {
    const request: Record<string, unknown> = { issueId }
    if (options.limit !== undefined) {
      request.limit = options.limit
    }
    if (options.beforeSeq !== undefined) {
      request.beforeSeq = options.beforeSeq
    }
    // Matter wraps these args with requestArgs(getIssueActivitySchema): { request: { issueId, ... } }.
    const value = await this.call<unknown>('matterIssues', 'getActivity', { request })
    if (!isPlainRecord(value)) {
      return { items: [] }
    }
    return {
      items: Array.isArray(value.items) ? value.items : [],
      ...(typeof value.nextBeforeSeq === 'number' ? { nextBeforeSeq: value.nextBeforeSeq } : {})
    }
  }

  /** `matterProjects/list` — workspace projects (PRJ). */
  async listProjects(
    options: { includeArchived?: boolean } = {}
  ): Promise<MatterProjectListResult> {
    const listOptions = options.includeArchived ? { includeArchived: true } : {}
    const value = await this.call<unknown>('matterProjects', 'list', { options: listOptions })
    return { projects: Array.isArray(value) ? value : [] }
  }

  /** `matterIdentity/listMembers` — member id to display name. Best-effort; callers fall back to ids. */
  async listMembers(): Promise<unknown[]> {
    const value = await this.call<unknown>('matterIdentity', 'listMembers', {})
    return Array.isArray(value) ? value : []
  }

  /** `matterIssues/create` — returns the created (or previously created, by `requestId`) issue DTO. */
  async createIssue(input: MatterCreateIssueInput): Promise<unknown> {
    const request: Record<string, unknown> = {
      requestId: input.requestId,
      title: input.title,
      issueType: input.issueType
    }
    if (input.projectId) {
      request.projectId = input.projectId
    }
    if (input.md !== undefined) {
      request.md = input.md
    }
    if (input.priority !== undefined && input.priority !== null) {
      request.priority = input.priority
    }
    if (input.areas !== undefined) {
      request.areas = input.areas
    }
    if (input.labels !== undefined) {
      request.labels = input.labels
    }
    if (input.assignees !== undefined) {
      request.assignees = input.assignees
    }
    return this.call<unknown>('matterIssues', 'create', { request })
  }

  /** `matterIssues/update` — metadata patch under `baseRev` optimistic concurrency. */
  async updateIssue(input: MatterUpdateIssueInput): Promise<unknown> {
    const patch: Record<string, unknown> = {}
    if (input.patch.title !== undefined) {
      patch.title = input.patch.title
    }
    if (input.patch.issueType !== undefined) {
      patch.issueType = input.patch.issueType
    }
    if (input.patch.priority !== undefined) {
      patch.priority = input.patch.priority
    }
    if (input.patch.areas !== undefined) {
      patch.areas = input.patch.areas
    }
    if (input.patch.labels !== undefined) {
      patch.labels = input.patch.labels
    }
    if (input.patch.startDate !== undefined) {
      patch.startDate = input.patch.startDate
    }
    if (input.patch.dueDate !== undefined) {
      patch.dueDate = input.patch.dueDate
    }
    return this.call<unknown>('matterIssues', 'update', {
      request: { issueId: input.issueId, baseRev: input.baseRev, patch }
    })
  }

  /** `matterIssues/updateContent` — Markdown body under `baseContentRev` optimistic concurrency. */
  async updateContent(input: MatterUpdateContentInput): Promise<unknown> {
    return this.call<unknown>('matterIssues', 'updateContent', {
      request: {
        issueId: input.issueId,
        baseContentRev: input.baseContentRev,
        md: input.md
      }
    })
  }

  /** `matterIssues/setStatus` — workflow status under `baseRev`. */
  async setStatus(input: MatterSetStatusInput): Promise<unknown> {
    return this.call<unknown>('matterIssues', 'setStatus', {
      request: {
        issueId: input.issueId,
        baseRev: input.baseRev,
        status: input.status,
        ...(input.noDeliverableReason ? { noDeliverableReason: input.noDeliverableReason } : {})
      }
    })
  }

  /** `matterIssues/setAssignees` — replaces the assignee set; returns the member ids after the write. */
  async setAssignees(input: MatterSetAssigneesInput): Promise<string[]> {
    const value = await this.call<unknown>('matterIssues', 'setAssignees', {
      request: { issueId: input.issueId, memberIds: input.memberIds }
    })
    return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : []
  }
}
