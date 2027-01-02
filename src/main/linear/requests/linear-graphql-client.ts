import { mainSessionFetch } from '../../network/main-session-fetch'
import { isPlainRecord } from '#shared/validation/plain-record'
import { errorMessage } from '#shared/errors/error-message'
import type { LinearWorkflowState } from '#shared/linear/workspace-types'
import {
  AuthenticationLinearError,
  LinearError,
  RateLimitedLinearError,
  ResponseUnreadableLinearError,
  isAuthFailurePayload,
  isRateLimitPayload,
  normalizeGraphQLErrors,
  parseLinearError
} from './linear-graphql-errors'

export { AuthenticationLinearError, LinearError, parseLinearError }

const DEFAULT_LINEAR_API_URL = 'https://api.linear.app/graphql'

export type LinearClientOptions = RequestInit & {
  apiKey?: string
  accessToken?: string
  apiUrl?: string
}

type LinearRawResponse<Data> = {
  data?: Data
  extensions?: Record<string, unknown>
  headers: Headers
  status: number
}

type LinearConnectionPage<TNode> = {
  nodes: TNode[]
  pageInfo: { hasNextPage: boolean; endCursor?: string | null }
  fetchNext: () => Promise<LinearConnectionPage<TNode>>
}

type RawConnection<TNode> = {
  nodes: TNode[]
  pageInfo: { hasNextPage: boolean; endCursor?: string | null }
}

type LinearViewerNode = {
  id: string
  displayName: string
  name?: string | null
  email?: string | null
  avatarUrl?: string | null
  organization: Promise<{ id: string; name: string; urlKey?: string | null }>
}

type LinearTeamNode = { id: string; name: string; key: string }
type LinearTeamLabelNode = { id: string; name: string; color: string; isGroup: boolean }
type LinearTeamMemberNode = {
  id: string
  displayName: string
  name?: string | null
  email?: string | null
  avatarUrl?: string | null
}

export type LinearTeamHandle = {
  id: string
  states: (variables?: { first?: number }) => Promise<LinearConnectionPage<LinearWorkflowState>>
  labels: (variables?: { first?: number }) => Promise<LinearConnectionPage<LinearTeamLabelNode>>
  members: (variables?: { first?: number }) => Promise<LinearConnectionPage<LinearTeamMemberNode>>
}

class LinearGraphQLClient {
  private readonly apiUrl: string
  private readonly baseHeaders: Headers
  private readonly requestInit: RequestInit

  constructor(options: LinearClientOptions) {
    this.apiUrl = options.apiUrl ?? DEFAULT_LINEAR_API_URL
    const { apiKey, accessToken, apiUrl: _apiUrl, headers, ...rest } = options
    this.requestInit = rest
    this.baseHeaders = new Headers({ 'Content-Type': 'application/json' })
    if (headers) {
      new Headers(headers).forEach((value, key) => this.baseHeaders.set(key, value))
    }
    if (apiKey) {
      this.baseHeaders.set('Authorization', apiKey)
    } else if (accessToken) {
      this.baseHeaders.set('Authorization', `Bearer ${accessToken}`)
    }
  }

  setHeader(key: string, value: string): void {
    this.baseHeaders.set(key, value)
  }

  private async executeRawRequest<
    Data,
    Variables extends Record<string, unknown> = Record<string, unknown>
  >(
    query: string,
    variables?: Variables,
    headers?: RequestInit['headers'],
    signal?: AbortSignal
  ): Promise<LinearRawResponse<Data>> {
    const mergedHeaders = new Headers(this.baseHeaders)
    if (headers) {
      new Headers(headers).forEach((value, key) => mergedHeaders.set(key, value))
    }
    const requestSignal =
      this.requestInit.signal && signal
        ? AbortSignal.any([this.requestInit.signal, signal])
        : (signal ?? this.requestInit.signal)
    let response: Response
    try {
      response = await mainSessionFetch(this.apiUrl, {
        ...this.requestInit,
        ...(requestSignal ? { signal: requestSignal } : {}),
        method: this.requestInit.method ?? 'POST',
        headers: mergedHeaders,
        body:
          this.requestInit.body ?? JSON.stringify({ query, ...(variables ? { variables } : {}) })
      })
    } catch (error) {
      const message = errorMessage(error)
      throw new LinearError(message, { cause: error })
    }

    let payload: Record<string, unknown> | null = null
    try {
      const parsed: unknown = await response.json()
      payload = isPlainRecord(parsed) ? parsed : null
    } catch (parseError) {
      if (response.ok) {
        const message = errorMessage(parseError)
        throw new ResponseUnreadableLinearError(`Linear API response parse failed: ${message}`, {
          status: response.status,
          cause: parseError
        })
      }
      payload = null
    }

    const errors = normalizeGraphQLErrors(payload?.errors)
    const data = payload?.data
    if (!response.ok || errors?.length) {
      const message = errors?.[0]?.message ?? `Linear API request failed (${response.status})`
      const details = { status: response.status, errors, data, raw: payload }
      if (isAuthFailurePayload(response.status, errors)) {
        throw new AuthenticationLinearError(message, details)
      }
      if (isRateLimitPayload(response.status, errors)) {
        throw new RateLimitedLinearError(message, details, response.headers)
      }
      throw new LinearError(message, details)
    }

    return {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: GraphQL response matches caller's selected document shape.
      data: data as Data | undefined,
      extensions: isPlainRecord(payload?.extensions) ? payload.extensions : undefined,
      headers: response.headers,
      status: response.status
    }
  }

  rawRequest<Data, Variables extends Record<string, unknown> = Record<string, unknown>>(
    query: string,
    variables?: Variables,
    headers?: RequestInit['headers'],
    signal?: AbortSignal
  ): Promise<LinearRawResponse<Data>> {
    return this.executeRawRequest<Data, Variables>(query, variables, headers, signal)
  }

  async request<Data, Variables extends Record<string, unknown> = Record<string, unknown>>(
    query: string,
    variables?: Variables,
    headers?: RequestInit['headers']
  ): Promise<Data> {
    const response = await this.executeRawRequest<Data, Variables>(query, variables, headers)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: GraphQL response matches caller's selected document shape.
    return response.data as Data
  }
}

function makeConnectionPage<TNode>(
  initial: RawConnection<TNode>,
  loadNext: (after: string) => Promise<RawConnection<TNode>>
): LinearConnectionPage<TNode> {
  const page: LinearConnectionPage<TNode> = {
    nodes: [...initial.nodes],
    pageInfo: { ...initial.pageInfo },
    async fetchNext() {
      if (!page.pageInfo.hasNextPage || !page.pageInfo.endCursor) {
        return page
      }
      const next = await loadNext(page.pageInfo.endCursor)
      page.nodes.push(...next.nodes)
      page.pageInfo = { ...next.pageInfo }
      return page
    }
  }
  return page
}

const VIEWER_QUERY = `query Viewer { viewer { id displayName name email avatarUrl organization { id name urlKey } } }`
const TEAMS_QUERY = `query Teams($first: Int, $after: String) { teams(first: $first, after: $after) { nodes { id name key } pageInfo { hasNextPage endCursor } } }`
const TEAM_STATES_QUERY = `query TeamStates($id: String!, $first: Int, $after: String) { team(id: $id) { defaultIssueState { id } states(first: $first, after: $after) { nodes { id name type color position } pageInfo { hasNextPage endCursor } } } }`
const TEAM_LABELS_QUERY = `query TeamLabels($id: String!, $first: Int, $after: String) { team(id: $id) { labels(first: $first, after: $after) { nodes { id name color isGroup } pageInfo { hasNextPage endCursor } } } }`
const TEAM_MEMBERS_QUERY = `query TeamMembers($id: String!, $first: Int, $after: String) { team(id: $id) { members(first: $first, after: $after) { nodes { id displayName name email avatarUrl } pageInfo { hasNextPage endCursor } } } }`
const ISSUE_CREATE_MUTATION = `mutation IssueCreate($input: IssueCreateInput!) { issueCreate(input: $input) { success issue { id identifier title url } } }`
const ISSUE_UPDATE_MUTATION = `mutation IssueUpdate($id: String!, $input: IssueUpdateInput!) { issueUpdate(id: $id, input: $input) { success } }`
const COMMENT_CREATE_MUTATION = `mutation CommentCreate($input: CommentCreateInput!) { commentCreate(input: $input) { success comment { id url } } }`
const COMMENT_UPDATE_MUTATION = `mutation CommentUpdate($id: String!, $input: CommentUpdateInput!) { commentUpdate(id: $id, input: $input) { success } }`
const COMMENT_DELETE_MUTATION = `mutation CommentDelete($id: String!) { commentDelete(id: $id) { success } }`
const ATTACHMENT_CREATE_MUTATION = `mutation AttachmentCreate($input: AttachmentCreateInput!) { attachmentCreate(input: $input) { success attachment { id } } }`

export class LinearClient {
  readonly options: LinearClientOptions
  readonly client: LinearGraphQLClient

  constructor(options: LinearClientOptions) {
    this.options = options
    this.client = new LinearGraphQLClient(options)
  }

  get viewer(): Promise<LinearViewerNode> {
    return this.client
      .request<{
        viewer: Omit<LinearViewerNode, 'organization'> & {
          organization: { id: string; name: string; urlKey?: string | null }
        }
      }>(VIEWER_QUERY)
      .then(({ viewer }) => ({ ...viewer, organization: Promise.resolve(viewer.organization) }))
  }

  async teams(variables: { first?: number } = {}): Promise<LinearConnectionPage<LinearTeamNode>> {
    const load = async (after?: string) => {
      const data = await this.client.request<{ teams: RawConnection<LinearTeamNode> }>(
        TEAMS_QUERY,
        { first: variables.first, after }
      )
      return data.teams
    }
    return makeConnectionPage(await load(), load)
  }

  async team(id: string): Promise<LinearTeamHandle> {
    const loadConnection = async <TNode>(
      query: string,
      field: 'labels' | 'members',
      first?: number
    ): Promise<LinearConnectionPage<TNode>> => {
      const load = async (after?: string) => {
        const data = await this.client.request<{
          team: Record<string, RawConnection<TNode>>
        }>(query, { id, first, after })
        return data.team[field]!
      }
      return makeConnectionPage(await load(), load)
    }
    return {
      id,
      states: async (vars) => {
        const load = async (after?: string) => {
          const { team } = await this.client.request<{
            team: {
              defaultIssueState?: { id: string } | null
              states: RawConnection<LinearWorkflowState>
            }
          }>(TEAM_STATES_QUERY, { id, first: vars?.first, after })
          const nodes = team.states.nodes.map((state) =>
            state.id === team.defaultIssueState?.id ? { ...state, isDefault: true } : state
          )
          return { ...team.states, nodes }
        }
        return makeConnectionPage(await load(), load)
      },
      labels: (vars) =>
        loadConnection<LinearTeamLabelNode>(TEAM_LABELS_QUERY, 'labels', vars?.first),
      members: (vars) =>
        loadConnection<LinearTeamMemberNode>(TEAM_MEMBERS_QUERY, 'members', vars?.first)
    }
  }

  async createIssue(input: Record<string, unknown>) {
    const data = await this.client.request<{
      issueCreate: {
        success: boolean
        issue?: { id: string; identifier: string; title: string; url: string } | null
      }
    }>(ISSUE_CREATE_MUTATION, { input })
    return {
      success: data.issueCreate.success,
      issue: Promise.resolve(data.issueCreate.issue ?? undefined)
    }
  }

  async updateIssue(id: string, input: Record<string, unknown>) {
    const data = await this.client.request<{ issueUpdate: { success: boolean } }>(
      ISSUE_UPDATE_MUTATION,
      { id, input }
    )
    return data.issueUpdate
  }

  async createComment(input: Record<string, unknown>) {
    const data = await this.client.request<{
      commentCreate: { success: boolean; comment?: { id: string; url?: string | null } | null }
    }>(COMMENT_CREATE_MUTATION, { input })
    return {
      success: data.commentCreate.success,
      comment: Promise.resolve(data.commentCreate.comment ?? undefined)
    }
  }

  async updateComment(id: string, input: Record<string, unknown>) {
    const data = await this.client.request<{ commentUpdate: { success: boolean } }>(
      COMMENT_UPDATE_MUTATION,
      { id, input }
    )
    return data.commentUpdate
  }

  async deleteComment(id: string) {
    const data = await this.client.request<{ commentDelete: { success: boolean } }>(
      COMMENT_DELETE_MUTATION,
      { id }
    )
    return data.commentDelete
  }

  async createAttachment(input: Record<string, unknown>) {
    const data = await this.client.request<{
      attachmentCreate: { success: boolean; attachment?: { id: string } | null }
    }>(ATTACHMENT_CREATE_MUTATION, { input })
    return {
      success: data.attachmentCreate.success,
      attachment: Promise.resolve(data.attachmentCreate.attachment ?? undefined)
    }
  }
}
