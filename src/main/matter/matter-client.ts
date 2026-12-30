/**
 * Local patch (item 188): HTTP JSON client for the Matter service (`POST /api/<namespace>/<method>`).
 * Envelope: `{ ok: true, value }` or `{ ok: false, error: { code, message, details? } }`.
 * Read-only in stage 1; bearer personal access token never leaves the host.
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
      throw new MatterRemoteError(
        'http/unreachable',
        error instanceof Error ? error.message : 'Could not reach the Matter service.'
      )
    } finally {
      clearTimeout(timer)
    }
    if (response.status === 401 || response.status === 403) {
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
      json = await response.json()
    } catch {
      throw new MatterRemoteError(
        'http/invalid-response',
        'Matter returned an unreadable response.',
        {
          status: response.status
        }
      )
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
    const args: Record<string, unknown> = { issueId }
    if (options.limit !== undefined) {
      args.limit = options.limit
    }
    if (options.beforeSeq !== undefined) {
      args.beforeSeq = options.beforeSeq
    }
    const value = await this.call<unknown>('matterIssues', 'getActivity', args)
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
}
