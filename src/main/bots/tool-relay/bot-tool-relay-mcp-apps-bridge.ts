// Connects BotToolRelay's HTTP and shared-process paths to RelayMcpAppStore, HTTP forwarding, and direct RPC.
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { BoundedMap } from '../../../shared/collections/bounded-map'
import type * as sharedProcesses from '../../mcp-servers/shared-process/shared-mcp-processes'
import type { SharedMcpAppObserver } from '../../mcp-servers/shared-process/shared-mcp-session'
import type * as credentials from '../tool-oauth/bot-tool-credential-source'
import type * as grants from './bot-tool-relay-grants'
import type { KeptRelayGrants } from './bot-tool-relay-kept-grants'
import { type RelayMcpAppStore, withMcpAppInitializeCapability } from './bot-tool-relay-mcp-apps'
import { sendRelayHttpMcpRpc } from './bot-tool-relay-mcp-rpc'
import type { RelayResponseObserver } from './bot-tool-relay-observed-response'
import { header, readBody, RelayRefusal } from './bot-tool-relay-requests'
import * as answers from './bot-tool-relay-sign-in-answer'
import { streamRelayUpstreamResponse } from './bot-tool-relay-tools-list-response'
import * as upstreamClient from './bot-tool-relay-upstream'

const SESSION_ENDED = 'This tool’s session ended. Start a new one.'
const credentialKey = (folder: string, credentialId: string) => `${folder}\0${credentialId}`

export type ForwardedRelayTarget = {
  owner: string
  scope: keyof grants.RelayFolders
  folder: string
  credentialId: string
  normalizeForAntigravity: boolean
  chatSessionId?: string
  serverName?: string
}

export function createSharedProcessMcpAppObserver(
  mcpApps: RelayMcpAppStore,
  chatSessionId: string,
  serverName: string,
  target: { owner: string; folder: string; serverId: string }
): SharedMcpAppObserver {
  mcpApps.registerServer(chatSessionId, serverName, {
    kind: 'shared-process',
    owner: target.owner,
    scope: 'host',
    folder: target.folder,
    serverId: target.serverId
  })
  return {
    onToolsList: (tools, paginated) =>
      mcpApps.recordToolsList(chatSessionId, serverName, tools, { append: paginated }),
    shouldInspectToolCall: (toolName) =>
      mcpApps.shouldInspectToolCall(chatSessionId, serverName, toolName),
    onToolCallResult: (toolName, args, result) =>
      mcpApps.recordToolCall(chatSessionId, serverName, {
        toolName,
        arguments: args,
        rawResult: result
      })
  }
}

export function createHttpMcpAppObserver(
  mcpApps: RelayMcpAppStore,
  chatSessionId: string,
  serverName: string
): RelayResponseObserver {
  return {
    shouldInspectToolCall: (toolName) =>
      mcpApps.shouldInspectToolCall(chatSessionId, serverName, toolName),
    onInitializeResult: (protocolVersion) =>
      mcpApps.updateHttpSession(chatSessionId, serverName, { protocolVersion }),
    onToolsList: (tools, paginated) =>
      mcpApps.recordToolsList(chatSessionId, serverName, tools, { append: paginated }),
    onToolCallResult: (toolName, args, result) =>
      mcpApps.recordToolCall(chatSessionId, serverName, {
        toolName,
        arguments: args,
        rawResult: result
      })
  }
}

export async function forwardRelayHttpRequest(
  deps: {
    fetchUpstream: upstreamClient.RelayFetch
    source: credentials.BotToolCredentialSource
    sessions: BoundedMap<string, string>
    problems: BoundedMap<string, string>
    mcpApps: RelayMcpAppStore
  },
  req: IncomingMessage,
  res: ServerResponse,
  target: ForwardedRelayTarget,
  signal: AbortSignal
): Promise<void> {
  const { owner, scope, folder, credentialId, normalizeForAntigravity, chatSessionId } = target
  const rawBody = req.method === 'POST' ? await readBody(req) : undefined
  const body = rawBody ? withMcpAppInitializeCapability(rawBody) : undefined
  const key = credentialKey(folder, credentialId)
  const logicalServer = target.serverName ?? credentialId
  const ask = async (
    refusal: { rejected?: string; refusedFresh?: string } = {}
  ): Promise<credentials.BotToolCredentialAnswer> => {
    const next = await deps
      .source({ host: 'local' as const, folder, credentialId, signal, ...refusal })
      .catch(() => ({ kind: 'unavailable' as const }))
    signal.throwIfAborted()
    return next
  }
  const sessionId = header(req, 'mcp-session-id')
  if (chatSessionId !== undefined) {
    deps.mcpApps.registerServer(chatSessionId, logicalServer, {
      kind: 'http',
      owner,
      scope,
      folder,
      credentialId,
      mcpSessionId: sessionId ?? null,
      protocolVersion: header(req, 'mcp-protocol-version') ?? null
    })
  }
  let answer = await ask()
  let upstream: Response
  for (let tries = 1; ; tries += 1) {
    if (answer.kind !== 'ready') {
      return answer.kind === 'sign-in-needed'
        ? answers.answerSignInNeeded(req, res, body)
        : answer.kind === 'unavailable'
          ? answers.answerUnavailable(req, res, body)
          : answers.answerToolGone(req, res, body, scope, answer.kind)
    }
    if (sessionId) {
      const known = deps.sessions.get(`${key}\0${sessionId}`)
      // Saved headers adopt an unknown session; a sign-in never does, so ended sessions can't return.
      if (known === undefined ? answer.bearer !== undefined : known !== answer.session) {
        throw new RelayRefusal(404, SESSION_ENDED)
      }
    }
    upstream = await upstreamClient.sendUpstream(deps.fetchUpstream, req, answer, body, signal)
    // Only Orca's own sign-in can renew a refused token; saved headers are passed on as refused.
    if (upstream.status !== 401 || answer.bearer === undefined) {
      break
    }
    await upstream.body?.cancel()
    if (tries === 2) {
      // A token fresh from the app was refused too: only a new sign-in helps, so the row says so.
      await ask({ refusedFresh: answer.bearer })
      return answers.answerSignInNeeded(req, res, body)
    }
    answer = await ask({ rejected: answer.bearer })
  }
  if (upstream.status >= 300 && upstream.status < 400) {
    await upstream.body?.cancel()
    throw new RelayRefusal(
      502,
      'The tool’s server redirected; Orca won’t send its saved values elsewhere.'
    )
  }
  if (upstream.status === 401 || upstream.status === 403) {
    deps.problems.set(key, upstreamClient.refusalProblem(upstream, answer))
    console.warn(`[bot-tool-relay] ${owner} ${credentialId} ${req.method} ${upstream.status}`)
  } else if (upstream.ok) {
    deps.problems.delete(key)
  }
  const returned = upstream.headers.get('mcp-session-id')
  if (returned) {
    deps.sessions.set(`${key}\0${returned}`, answer.session)
    if (chatSessionId !== undefined) {
      deps.mcpApps.updateHttpSession(chatSessionId, logicalServer, { mcpSessionId: returned })
    }
  }
  if (req.method === 'DELETE' && sessionId && upstream.ok) {
    deps.sessions.delete(`${key}\0${sessionId}`)
    if (chatSessionId !== undefined) {
      deps.mcpApps.clearHttpSession(chatSessionId, logicalServer, sessionId)
    }
  }
  const observer =
    chatSessionId !== undefined
      ? createHttpMcpAppObserver(deps.mcpApps, chatSessionId, logicalServer)
      : undefined
  await streamRelayUpstreamResponse(
    req,
    res,
    upstream,
    body,
    normalizeForAntigravity,
    signal,
    observer
  )
}

export async function callRelayMcpMethod(
  deps: {
    mcpApps: RelayMcpAppStore
    kept: Pick<KeptRelayGrants, 'isHostRevoked'>
    fetchUpstream: upstreamClient.RelayFetch
    source: credentials.BotToolCredentialSource
    processes: () => sharedProcesses.RelayProcesses | null
  },
  chatSessionId: string,
  serverName: string,
  method: string,
  params: Record<string, unknown>,
  options?: { signal?: AbortSignal; timeoutMs?: number }
): Promise<unknown> {
  const entry = deps.mcpApps.getServer(chatSessionId, serverName)
  if (!entry) {
    throw new Error(`MCP server ${serverName} is not connected in this chat.`)
  }
  const { target } = entry
  if (target.scope === 'host' && deps.kept.isHostRevoked(target.owner)) {
    throw new Error('This bot no longer has access to host MCP servers.')
  }
  if (target.kind === 'shared-process') {
    const processes = deps.processes()
    if (!processes?.request) {
      throw new Error(`MCP server ${serverName} is unavailable.`)
    }
    return processes.request(target.folder, target.serverId, method, params, options)
  }
  return sendRelayHttpMcpRpc({
    fetchUpstream: deps.fetchUpstream,
    source: deps.source,
    target,
    method,
    params,
    ...options
  })
}
