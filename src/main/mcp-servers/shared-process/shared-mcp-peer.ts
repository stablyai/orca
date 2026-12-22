// Both ends of a shared server as bare MCP protocol peers. The SDK's Client and Server build its JSON
// Schema validator (ajv), which the packaged app doesn't ship; Orca only passes messages on, so it
// needs the protocol's ids, progress, cancel and timeouts, and the few answers below.
import { Protocol, type RequestHandlerExtra } from '@modelcontextprotocol/sdk/shared/protocol.js'
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js'
import {
  InitializeRequestSchema,
  InitializeResultSchema,
  LATEST_PROTOCOL_VERSION,
  LoggingLevelSchema,
  ResultSchema,
  SetLevelRequestSchema,
  SUPPORTED_PROTOCOL_VERSIONS,
  type ClientCapabilities,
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

  /** An agent's request, sent on as this peer's own; its progress and cancel go along. */
  passOn(
    { method, params }: JSONRPCRequest,
    extra: RequestHandlerExtra<Request, Notification>,
    signal: AbortSignal | undefined,
    timeout: number
  ): Promise<Result> {
    const token = params?._meta?.progressToken
    return this.request({ method, ...(params ? { params } : {}) }, ResultSchema, {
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
}

/** Orca as the child's client, declaring only elicitation, which it relays to the calling agent. */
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
        capabilities: { elicitation: { form: {}, url: {} } },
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
  capabilities: () => ClientCapabilities | null
} {
  const peer = new McpPeer()
  let threshold: LoggingLevel | null = null
  let levelVersion = 0
  let agentCapabilities: ClientCapabilities | null = null
  peer.setRequestHandler(InitializeRequestSchema, ({ params }) => {
    agentCapabilities = params.capabilities
    return {
      protocolVersion: SUPPORTED_PROTOCOL_VERSIONS.includes(params.protocolVersion)
        ? params.protocolVersion
        : LATEST_PROTOCOL_VERSION,
      capabilities: child.capabilities,
      serverInfo: child.serverInfo,
      ...(child.instructions ? { instructions: child.instructions } : {})
    }
  })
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
    level: () => threshold,
    capabilities: () => agentCapabilities
  }
}
