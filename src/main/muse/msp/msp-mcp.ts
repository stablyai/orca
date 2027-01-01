// MCP panel operations (`manageMcp`) for Muse MSP sessions via `mcpServer/*` methods.

import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import {
  agentSessionMcpFailureMessage,
  agentSessionMcpWebUrl,
  type AgentSessionMcpOperation,
  type AgentSessionMcpResult,
  type AgentSessionMcpServer,
  type AgentSessionMcpServerStatus
} from '#shared/agent-session/options/protocol/agent-session-mcp'
import type { MspConnection } from './msp-connection'

const MCP_TIMEOUT_MS = 15_000

const mcpListRowSchema = lazyZodSchema(() =>
  z.looseObject({
    name: z.string(),
    source: z.string().optional(),
    transport: z.string().optional(),
    oauth: z.string().optional()
  })
)

const mcpInventoryRowSchema = lazyZodSchema(() =>
  z.looseObject({
    name: z.string(),
    state: z.string(),
    required: z.boolean().optional(),
    error: z.string().optional(),
    tools: z.array(z.string()).optional()
  })
)

function mapInventoryState(state: string, oauth?: string): AgentSessionMcpServerStatus {
  const lower = state.toLowerCase()
  if (lower === 'connected' || lower === 'ready' || lower === 'running' || lower === 'live') {
    return 'connected'
  }
  if (lower === 'connecting' || lower === 'starting' || lower === 'pending') {
    return 'pending'
  }
  if (lower === 'disabled') {
    return 'disabled'
  }
  if (lower.includes('auth') || oauth === 'loggedOut') {
    return 'needs-auth'
  }
  if (lower === 'failed' || lower === 'forfeited' || lower === 'error') {
    return 'failed'
  }
  return 'unreported'
}

export async function listMuseMspMcpServers(
  connection: MspConnection,
  sessionId?: string,
  requireResponse = false
): Promise<AgentSessionMcpServer[]> {
  if (!connection.experimentalApi) {
    return []
  }
  const [listOutcome, invOutcome] = await Promise.allSettled([
    connection.request<{ servers?: unknown[] }>('mcpServer/list', sessionId ? { sessionId } : {}, {
      timeoutMs: MCP_TIMEOUT_MS
    }),
    sessionId
      ? connection.request<{ servers?: unknown[] }>(
          'mcpServer/readInventory',
          { sessionId, includeTools: true },
          { timeoutMs: MCP_TIMEOUT_MS }
        )
      : Promise.resolve(null)
  ])
  const listRaw = listOutcome.status === 'fulfilled' ? listOutcome.value : null
  const invRaw = invOutcome.status === 'fulfilled' ? invOutcome.value : null
  if (
    requireResponse &&
    listOutcome.status === 'rejected' &&
    (!sessionId || invOutcome.status === 'rejected')
  ) {
    throw listOutcome.reason
  }
  const inventoryByName = new Map<string, z.infer<typeof mcpInventoryRowSchema>>()
  for (const row of invRaw?.servers ?? []) {
    const parsed = mcpInventoryRowSchema.safeParse(row)
    if (parsed.success) {
      inventoryByName.set(parsed.data.name, parsed.data)
    }
  }
  const seen = new Set<string>()
  const servers: AgentSessionMcpServer[] = []
  for (const row of listRaw?.servers ?? []) {
    const parsed = mcpListRowSchema.safeParse(row)
    if (!parsed.success) {
      continue
    }
    const { name, source, oauth } = parsed.data
    seen.add(name)
    const inv = inventoryByName.get(name)
    const status = inv
      ? mapInventoryState(inv.state, oauth)
      : oauth === 'loggedOut'
        ? 'needs-auth'
        : sessionId
          ? 'unreported'
          : 'not-started'
    servers.push({
      name,
      status,
      source: source ?? null,
      toolCount: inv?.tools ? inv.tools.length : null,
      error: inv?.error ?? null,
      canSignIn: oauth === 'loggedOut' || oauth === 'loggedIn',
      canReconnect: Boolean(sessionId),
      canToggle: false
    })
  }
  for (const [name, inv] of inventoryByName) {
    if (seen.has(name)) {
      continue
    }
    servers.push({
      name,
      status: mapInventoryState(inv.state),
      source: 'session',
      toolCount: inv.tools ? inv.tools.length : null,
      error: inv.error ?? null,
      canSignIn: false,
      canReconnect: Boolean(sessionId),
      canToggle: false
    })
  }
  return servers
}

export async function runMuseMspMcpOperation(input: {
  connection: MspConnection
  sessionId: string
  operation: AgentSessionMcpOperation
}): Promise<AgentSessionMcpResult> {
  const { connection, sessionId, operation } = input
  if (!connection.experimentalApi) {
    return { status: 'unsupported' }
  }
  try {
    switch (operation.action) {
      case 'status':
        return { status: 'ok', servers: await listMuseMspMcpServers(connection, sessionId, true) }
      case 'reconnect': {
        await connection.request(
          'mcpServer/reconnect',
          { sessionId, name: operation.server },
          { timeoutMs: MCP_TIMEOUT_MS }
        )
        return { status: 'ok', servers: await listMuseMspMcpServers(connection, sessionId) }
      }
      case 'signIn': {
        const res = await connection.request<{ authorizationUrl?: unknown }>(
          'mcpServer/oauthLogin',
          { serverName: operation.server, name: operation.server },
          { timeoutMs: MCP_TIMEOUT_MS }
        )
        const url = agentSessionMcpWebUrl(res?.authorizationUrl)
        const servers = await listMuseMspMcpServers(connection, sessionId)
        if (!url) {
          return { status: 'failed', message: 'Muse did not return a valid MCP sign-in URL.' }
        }
        return {
          status: 'ok',
          servers,
          signIn: { server: operation.server, url, finish: 'external' }
        }
      }
      case 'finishSignIn':
      case 'toggle':
        return { status: 'unsupported' }
    }
  } catch (error) {
    return { status: 'failed', message: agentSessionMcpFailureMessage(error) }
  }
}
