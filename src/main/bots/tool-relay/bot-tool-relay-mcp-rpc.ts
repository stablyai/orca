// Direct MCP JSON-RPC calls (resources/read, tools/call, tools/list) from Orca to a relayed HTTP server.
import { LATEST_PROTOCOL_VERSION } from '@modelcontextprotocol/sdk/types.js'
import { MCP_APP_MIME_TYPE } from '../../../shared/native-chat/mcp-apps/native-chat-mcp-app'
import type { BotToolCredentialSource } from '../tool-oauth/bot-tool-credential-source'
import { MCP_APP_EXTENSION_ID } from './bot-tool-relay-mcp-apps-protocol'
import { parseMcpHttpRpcResponse } from './bot-tool-relay-mcp-rpc-parse'
import type { ReadyAnswer, RelayFetch } from './bot-tool-relay-upstream'

const DEFAULT_RPC_TIMEOUT_MS = 30_000
const EPHEMERAL_CLEANUP_TIMEOUT_MS = 5_000

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export type RelayHttpRpcTarget = {
  folder: string
  credentialId: string
  mcpSessionId: string | null
  protocolVersion: string | null
}

async function postJsonRpc(
  fetchUpstream: RelayFetch,
  answer: ReadyAnswer,
  payload: Record<string, unknown>,
  session: { mcpSessionId: string | null; protocolVersion: string | null },
  signal: AbortSignal
): Promise<Response> {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    ...(session.mcpSessionId ? { 'mcp-session-id': session.mcpSessionId } : {}),
    ...(session.protocolVersion ? { 'mcp-protocol-version': session.protocolVersion } : {}),
    ...answer.headers
  }
  return fetchUpstream(answer.url, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
    redirect: 'manual',
    signal
  })
}

async function fetchWithCredentialRetry(
  source: BotToolCredentialSource,
  target: Pick<RelayHttpRpcTarget, 'folder' | 'credentialId'>,
  send: (answer: ReadyAnswer) => Promise<Response>,
  signal: AbortSignal
): Promise<{ response: Response; answer: ReadyAnswer }> {
  const ask = async (refusal: { rejected?: string; refusedFresh?: string } = {}) => {
    const next = await source({
      host: 'local',
      folder: target.folder,
      credentialId: target.credentialId,
      signal,
      ...refusal
    }).catch(() => ({ kind: 'unavailable' as const }))
    signal.throwIfAborted()
    return next
  }
  let answer = await ask()
  for (let tries = 1; ; tries += 1) {
    if (answer.kind !== 'ready') {
      throw new Error('This MCP server is unavailable or needs sign-in.')
    }
    const response = await send(answer)
    if (response.status !== 401 || answer.bearer === undefined) {
      if (response.status >= 300 && response.status < 400) {
        await response.body?.cancel()
        throw new Error('The tool’s server redirected; Orca won’t send its saved values elsewhere.')
      }
      return { response, answer }
    }
    await response.body?.cancel()
    if (tries === 2) {
      await ask({ refusedFresh: answer.bearer })
      throw new Error('This MCP server needs sign-in.')
    }
    answer = await ask({ rejected: answer.bearer })
  }
}

/** Sends a direct MCP JSON-RPC request to a relayed HTTP server, falling back to an ephemeral session on 404/400. */
export async function sendRelayHttpMcpRpc(input: {
  fetchUpstream: RelayFetch
  source: BotToolCredentialSource
  target: RelayHttpRpcTarget
  method: string
  params: Record<string, unknown>
  signal?: AbortSignal
  timeoutMs?: number
}): Promise<unknown> {
  const timeout = AbortSignal.timeout(input.timeoutMs ?? DEFAULT_RPC_TIMEOUT_MS)
  const signal = input.signal ? AbortSignal.any([input.signal, timeout]) : timeout
  const requestId = 1
  const payload = { jsonrpc: '2.0', id: requestId, method: input.method, params: input.params }
  const primary = await fetchWithCredentialRetry(
    input.source,
    input.target,
    (answer) =>
      postJsonRpc(
        input.fetchUpstream,
        answer,
        payload,
        {
          mcpSessionId: input.target.mcpSessionId,
          protocolVersion: input.target.protocolVersion
        },
        signal
      ),
    signal
  )
  if (primary.response.ok) {
    return parseMcpHttpRpcResponse(primary.response, requestId, input.method)
  }
  const status = primary.response.status
  await primary.response.body?.cancel()
  // Retry once with an ephemeral MCP session if the server rejected a missing or expired session ID.
  if (status !== 404 && status !== 400) {
    throw new Error(`MCP ${input.method} failed with HTTP ${status}.`)
  }
  const initRes = await postJsonRpc(
    input.fetchUpstream,
    primary.answer,
    {
      jsonrpc: '2.0',
      id: 0,
      method: 'initialize',
      params: {
        protocolVersion: input.target.protocolVersion ?? LATEST_PROTOCOL_VERSION,
        capabilities: {
          extensions: { [MCP_APP_EXTENSION_ID]: { mimeTypes: [MCP_APP_MIME_TYPE] } }
        },
        clientInfo: { name: 'orca', version: '1.0.0' }
      }
    },
    { mcpSessionId: null, protocolVersion: null },
    signal
  )
  if (!initRes.ok) {
    await initRes.body?.cancel()
    throw new Error(`MCP ${input.method} failed with HTTP ${status}.`)
  }
  const ephemeralSessionId = initRes.headers.get('mcp-session-id')
  const initResult = await parseMcpHttpRpcResponse(initRes, 0, 'initialize')
  const negotiatedVersion =
    isRecord(initResult) && typeof initResult.protocolVersion === 'string'
      ? initResult.protocolVersion
      : (input.target.protocolVersion ?? LATEST_PROTOCOL_VERSION)
  const ephemeralSession = {
    mcpSessionId: ephemeralSessionId,
    protocolVersion: negotiatedVersion
  }
  try {
    const initializedRes = await postJsonRpc(
      input.fetchUpstream,
      primary.answer,
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      ephemeralSession,
      signal
    )
    await initializedRes.body?.cancel()
    const retryRes = await postJsonRpc(
      input.fetchUpstream,
      primary.answer,
      payload,
      ephemeralSession,
      signal
    )
    if (!retryRes.ok) {
      await retryRes.body?.cancel()
      throw new Error(`MCP ${input.method} failed with HTTP ${retryRes.status}.`)
    }
    return await parseMcpHttpRpcResponse(retryRes, requestId, input.method)
  } finally {
    if (ephemeralSessionId) {
      void input
        .fetchUpstream(primary.answer.url, {
          method: 'DELETE',
          headers: {
            'mcp-session-id': ephemeralSessionId,
            'mcp-protocol-version': negotiatedVersion,
            ...primary.answer.headers
          },
          redirect: 'manual',
          signal: AbortSignal.timeout(EPHEMERAL_CLEANUP_TIMEOUT_MS)
        })
        .then((res) => res.body?.cancel())
        .catch(() => {})
    }
  }
}
