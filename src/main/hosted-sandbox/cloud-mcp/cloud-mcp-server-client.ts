// HTTPS client for Orca Cloud MCP servers on the control plane (/v1/mcp-servers, behind CLOUD_MCP_SERVERS).
// Same bearer and fetch as Cloud projects. A header value only ever travels in a request body; no response
// carries one back.
import type { z } from 'zod'
import {
  CLOUD_MCP_SERVER_ID,
  CloudMcpServerDeletedResponseSchema,
  CloudMcpServerListResponseSchema,
  CloudMcpServerResponseSchema,
  CloudMcpSignInStartSchema,
  CloudMcpSignedInSchema,
  CloudMcpSignedOutSchema,
  type CloudMcpSignInStart,
  type CloudMcpServerCreateInput,
  type CloudMcpServerListResponse,
  type CloudMcpServerUpdateInput,
  type CloudMcpServerView
} from '../../../shared/hosted-sandbox/cloud-mcp-server-wire'
import {
  errorFromResponse,
  HostedEnvironmentRequestError,
  parseBaseUrl,
  readJson,
  transportError
} from '../environments/hosted-environment-http'

export type CloudMcpServerClient = {
  list(signal?: AbortSignal): Promise<CloudMcpServerListResponse>
  create(input: CloudMcpServerCreateInput, signal?: AbortSignal): Promise<CloudMcpServerView>
  update(
    id: string,
    patch: CloudMcpServerUpdateInput,
    signal?: AbortSignal
  ): Promise<CloudMcpServerView>
  remove(id: string, signal?: AbortSignal): Promise<void>
  /** Orca Cloud's own sign-in, its redirect being this desktop's loopback. */
  signIn(id: string, redirectUri: string, signal?: AbortSignal): Promise<CloudMcpSignInStart>
  /** The redirect's query this desktop caught; Orca Cloud trades the code itself. */
  finishSignIn(id: string, flowId: string, query: string, signal?: AbortSignal): Promise<void>
  signOut(id: string, signal?: AbortSignal): Promise<void>
}

type CloudMcpServerClientOptions = {
  baseUrl: string
  getAccessToken: (signal?: AbortSignal) => Promise<string>
  fetch?: (input: URL, init: RequestInit) => Promise<Response>
  timeoutMs?: number
}

export function createCloudMcpServerClient(
  options: CloudMcpServerClientOptions
): CloudMcpServerClient {
  const base = parseBaseUrl(options.baseUrl)
  const doFetch = options.fetch ?? fetch
  const timeoutMs = options.timeoutMs ?? 60_000

  async function call<T>(
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    path: string,
    schema: z.ZodType<T>,
    init: { body?: unknown; signal?: AbortSignal } = {}
  ): Promise<T> {
    const timeout = AbortSignal.timeout(timeoutMs)
    const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout
    let response: Response
    let payload: unknown
    try {
      const token = await options.getAccessToken(signal)
      response = await doFetch(new URL(path, base), {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          accept: 'application/json',
          ...(init.body === undefined ? {} : { 'content-type': 'application/json' })
        },
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
        // Why: a redirect could forward the bearer token (and a header value in the body) elsewhere.
        redirect: 'manual',
        signal
      })
      payload = await readJson(response)
    } catch (error) {
      throw transportError(error, init.signal, timeout)
    }
    if (!response.ok) {
      throw errorFromResponse(response.status, payload)
    }
    const parsed = schema.safeParse(payload)
    if (!parsed.success) {
      throw new HostedEnvironmentRequestError(
        'invalid_response',
        null,
        'Orca Cloud returned an unexpected response.',
        response.status
      )
    }
    return parsed.data
  }

  return {
    list: (signal) => call('GET', 'v1/mcp-servers', CloudMcpServerListResponseSchema, { signal }),
    create: async (input, signal) =>
      (await call('POST', 'v1/mcp-servers', CloudMcpServerResponseSchema, { body: input, signal }))
        .server,
    update: async (id, patch, signal) =>
      (await call('PATCH', serverPath(id), CloudMcpServerResponseSchema, { body: patch, signal }))
        .server,
    remove: async (id, signal) => {
      await call('DELETE', serverPath(id), CloudMcpServerDeletedResponseSchema, { signal })
    },
    signIn: (id, redirectUri, signal) =>
      call('POST', `${serverPath(id)}/sign-in`, CloudMcpSignInStartSchema, {
        body: { redirectUri },
        signal
      }),
    finishSignIn: async (id, flowId, query, signal) => {
      await call('POST', `${serverPath(id)}/sign-in/finish`, CloudMcpSignedInSchema, {
        body: { flowId, query },
        signal
      })
    },
    signOut: async (id, signal) => {
      await call('DELETE', `${serverPath(id)}/sign-in`, CloudMcpSignedOutSchema, { signal })
    }
  }
}

function serverPath(id: string): string {
  if (!CLOUD_MCP_SERVER_ID.test(id)) {
    throw new HostedEnvironmentRequestError('invalid_request', 'server_id', 'Invalid server id.')
  }
  return `v1/mcp-servers/${id}`
}
