// Both ends of a shared server as bare MCP protocol peers. The SDK's Client and Server build its JSON
// Schema validator (ajv), which the packaged app doesn't ship; Orca only passes messages on, so it
// needs the protocol's ids, progress, cancel and timeouts, and the few answers below.
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import {
  forceTerminateProcessTree,
  signalProcessTree
} from '@orca/process-host/process-tree-termination'
import { Protocol } from '@modelcontextprotocol/sdk/shared/protocol.js'
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js'
import { MCP_APP_MIME_TYPE } from '../../../shared/native-chat/mcp-apps/native-chat-mcp-app'
import type { RequestHandlerExtra } from '@modelcontextprotocol/sdk/shared/protocol.js'
import {
  InitializeRequestSchema,
  InitializeResultSchema,
  LATEST_PROTOCOL_VERSION,
  LoggingLevelSchema,
  LoggingMessageNotificationSchema,
  ResourceUpdatedNotificationSchema,
  ResultSchema,
  SetLevelRequestSchema,
  SUPPORTED_PROTOCOL_VERSIONS,
  type InitializeResult,
  type JSONRPCRequest,
  type LoggingLevel,
  type Notification,
  type Request,
  type Result
} from '@modelcontextprotocol/sdk/types.js'

/** An MCP endpoint that checks no capabilities: each side declared its own, and Orca forwards between them. */
export class McpPeer extends Protocol<Request, Notification, Result> {
  protected assertCapabilityForMethod(): void {}
  protected assertNotificationCapability(): void {}
  protected assertRequestHandlerCapability(): void {}
  protected assertTaskCapability(): void {}
  protected assertTaskHandlerCapability(): void {}
}

/** Fans out child notifications to active agent sessions honoring log-level and resource filters. */
export function broadcastChildNotification(
  notification: Notification,
  sessions: ReadonlyMap<string, { server: McpPeer; wants: (level: LoggingLevel) => boolean }>,
  subscribersFor: (uri: string) => ReadonlySet<string> | undefined
): void {
  const log = LoggingMessageNotificationSchema.safeParse(notification)
  const updated = ResourceUpdatedNotificationSchema.safeParse(notification)
  const to = updated.success ? subscribersFor(updated.data.params.uri) : null
  for (const [id, session] of sessions) {
    if ((to && !to.has(id)) || (log.success && !session.wants(log.data.params.level))) {
      continue
    }
    void session.server.notification(notification).catch(() => {})
  }
}

/** Signals a shared child's process tree and force-terminates it after `graceMs` unless `now`. */
export function stopSharedMcpChildTree(
  child: ChildProcessWithoutNullStreams | null,
  now: boolean,
  graceMs: number
): void {
  if (!child) {
    return
  }
  void signalProcessTree(child, now ? 'SIGKILL' : 'SIGTERM')
  if (!now) {
    setTimeout(() => void forceTerminateProcessTree(child), graceMs).unref()
  }
}

/** Sends an agent's JSON-RPC request to the shared child, forwarding progress and cancellation. */
export function sendSharedMcpChildRequest(
  client: McpPeer,
  { method, params }: JSONRPCRequest,
  extra: RequestHandlerExtra<Request, Notification>,
  signal: AbortSignal | undefined,
  timeout: number
): Promise<Result> {
  const token = params?._meta?.progressToken
  return client.request({ method, ...(params ? { params } : {}) }, ResultSchema, {
    ...(signal ? { signal } : {}),
    timeout,
    resetTimeoutOnProgress: true,
    ...(token === undefined
      ? {}
      : {
          onprogress: (progress) =>
            void extra
              .sendNotification({
                method: 'notifications/progress',
                params: { ...progress, progressToken: token }
              })
              .catch(() => {})
        })
  })
}

/** Sends a direct MCP request to a live shared child process (used by Orca for MCP Apps). */
export async function requestSharedMcpChild(
  ready: Promise<void>,
  isStopped: () => boolean,
  name: string,
  client: McpPeer,
  method: string,
  params: Record<string, unknown>,
  defaultTimeoutMs: number,
  options?: { signal?: AbortSignal; timeoutMs?: number }
): Promise<Result> {
  await ready
  if (isStopped()) {
    throw new Error(`${name}'s shared process is not running.`)
  }
  return client.request({ method, params }, ResultSchema, {
    ...(options?.signal ? { signal: options.signal } : {}),
    timeout: options?.timeoutMs ?? defaultTimeoutMs
  })
}

/** Orca as the child's client, advertising MCP Apps UI support; returns the child's answer. */
export async function initializeChild(
  peer: McpPeer,
  transport: Transport,
  timeout: number
): Promise<InitializeResult> {
  await peer.connect(transport)
  const result = await peer.request(
    {
      method: 'initialize',
      params: {
        protocolVersion: LATEST_PROTOCOL_VERSION,
        capabilities: {
          extensions: {
            'io.modelcontextprotocol/ui': {
              mimeTypes: [MCP_APP_MIME_TYPE]
            }
          }
        },
        clientInfo: { name: 'orca', version: '1.0.0' }
      }
    },
    InitializeResultSchema,
    { timeout }
  )
  if (!SUPPORTED_PROTOCOL_VERSIONS.includes(result.protocolVersion)) {
    throw new Error(`the server speaks MCP ${result.protocolVersion}, which Orca doesn't`)
  }
  await peer.notification({ method: 'notifications/initialized' })
  return result
}

const SEVERITY = LoggingLevelSchema.options

/** The most verbose (lowest-severity) logging level requested across active sessions, or null. */
export function minLoggingLevel(levels: Iterable<LoggingLevel | null>): LoggingLevel | null {
  let minIndex = Infinity
  let min: LoggingLevel | null = null
  for (const level of levels) {
    if (level === null) {
      continue
    }
    const index = SEVERITY.indexOf(level)
    if (index !== -1 && index < minIndex) {
      minIndex = index
      min = level
    }
  }
  return min
}

export function jsonRpcRequestIds(body: unknown): (string | number)[] {
  const items = Array.isArray(body) ? body : [body]
  const ids: (string | number)[] = []
  for (const item of items) {
    if (
      typeof item === 'object' &&
      item !== null &&
      'method' in item &&
      'id' in item &&
      (typeof item.id === 'string' || typeof item.id === 'number')
    ) {
      ids.push(item.id)
    }
  }
  return ids
}

export function abortAll(aborts: Map<string | number, AbortController>): void {
  for (const controller of aborts.values()) {
    controller.abort()
  }
  aborts.clear()
}

/**
 * One agent session's server end, introduced as the child: its info, capabilities and instructions,
 * at the agent's protocol version when Orca speaks it. `wants` says whether a log line at `level`
 * passes the session's own `logging/setLevel`.
 */
export function agentSessionPeer(
  child: InitializeResult,
  onSetLevel?: (level: LoggingLevel) => Promise<void> | void
): {
  peer: McpPeer
  wants: (level: LoggingLevel) => boolean
  level: () => LoggingLevel | null
} {
  const peer = new McpPeer()
  let threshold: LoggingLevel | null = null
  let levelVersion = 0
  peer.setRequestHandler(InitializeRequestSchema, ({ params }) => ({
    protocolVersion: SUPPORTED_PROTOCOL_VERSIONS.includes(params.protocolVersion)
      ? params.protocolVersion
      : LATEST_PROTOCOL_VERSION,
    capabilities: child.capabilities,
    serverInfo: child.serverInfo,
    ...(child.instructions ? { instructions: child.instructions } : {})
  }))
  if (child.capabilities.logging) {
    peer.setRequestHandler(SetLevelRequestSchema, async ({ params }) => {
      const previous = threshold
      const version = ++levelVersion
      threshold = params.level
      try {
        await onSetLevel?.(params.level)
      } catch (error) {
        if (levelVersion === version) {
          threshold = previous
        }
        throw error
      }
      return {}
    })
  }
  return {
    peer,
    wants: (level) => threshold === null || SEVERITY.indexOf(level) >= SEVERITY.indexOf(threshold),
    level: () => threshold
  }
}
