// `orca mcp connect`'s stdio side: the agent starts it as an MCP server and it becomes the host's
// server (its HTTP address, through Orca's relay when Orca holds the sign-in, or its command). A
// server that's off for the session answers as one with no tools and stays up, so the agent never
// shows it failing. Each message is forwarded as it arrives: the agent's stdio may cross WSL interop.
import type { McpServerConnection } from '../../../shared/mcp-servers/mcp-servers'
import {
  StreamableHTTPClientTransport,
  StreamableHTTPError
} from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js'
import { errnoCodeOrUnknown } from '../../../shared/errors/errno-code'
import { answerWithNoTools } from './mcp-no-tools-server'

type Connect = () => Promise<McpServerConnection>
type HttpConnection = Extract<McpServerConnection, { url: string }>
type CommandConnection = Extract<McpServerConnection, { command: string }>
export type RunMcpCommand = (connection: CommandConnection, cwd: string) => Promise<number>

/** A replayed handshake that gets no answer fails the message instead of holding every later one. */
const HANDSHAKE_TIMEOUT_MS = 30_000
const RECONNECT_ID = 'orca-reconnect-'

const waitForShutdown = (): Promise<void> =>
  new Promise((resolve) => {
    const done = (): void => {
      process.stdin.off('end', done).off('close', done)
      process.off('SIGINT', done).off('SIGTERM', done)
      resolve()
    }
    process.stdin.once('end', done).once('close', done)
    process.once('SIGINT', done).once('SIGTERM', done)
  })

/** Bridges until the agent closes stdin (or the command ends); resolves to the exit code. */
export async function bridgeMcpServer(
  connect: Connect,
  version: string,
  runCommand: RunMcpCommand,
  cwd = process.cwd()
): Promise<number> {
  const connection = await connect()
  if (!connection.on) {
    await serveNoTools(version)
    return 0
  }
  if ('command' in connection) {
    return await runCommand(connection, cwd)
  }
  const bridge = new HttpBridge(new StdioServerTransport(), connection, connect)
  await bridge.run()
  return 0
}

async function serveNoTools(version: string): Promise<void> {
  const stdio = new StdioServerTransport()
  answerWithNoTools(stdio, version)
  const ended = waitForShutdown()
  await stdio.start()
  await ended
  await stdio.close()
}

/**
 * The server never ran the message: nothing listened (Orca restarted, so its relay moved), or it
 * refused the token or session before running anything.
 */
function neverReachedServer(error: unknown): boolean {
  if (error instanceof StreamableHTTPError) {
    return error.code === 401 || error.code === 403 || error.code === 404
  }
  return error instanceof Error && errnoCodeOrUnknown(error.cause) === 'ECONNREFUSED'
}

const isRequest = (
  message: JSONRPCMessage
): message is JSONRPCMessage & { id: string | number; method: string } =>
  'method' in message && 'id' in message
const isInitialize = (message: JSONRPCMessage): boolean =>
  isRequest(message) && message.method === 'initialize'
const isInitialized = (message: JSONRPCMessage): boolean =>
  'method' in message && !('id' in message) && message.method === 'notifications/initialized'
const cancelledRequestId = (message: JSONRPCMessage): string | number | null => {
  if (!('method' in message) || 'id' in message || message.method !== 'notifications/cancelled') {
    return null
  }
  const id = message.params?.requestId
  return typeof id === 'string' || typeof id === 'number' ? id : null
}

/**
 * stdio to a Streamable HTTP server. When a send fails (Orca restarted, so its relay moved and its
 * token changed, or the server dropped the session), it asks the host again, replays the agent's
 * handshake on a fresh session and sends the message once more.
 */
export class HttpBridge {
  private upstream: StreamableHTTPClientTransport | null = null
  private generation = 0
  private reopening: Promise<void> | null = null
  private handshake: Promise<void> = Promise.resolve()
  private initialize: (JSONRPCMessage & { id: string | number }) | null = null
  private initialized = false
  private readonly pending = new Map<string | number, StreamableHTTPClientTransport>()
  private readonly sending = new Set<string | number>()
  private readonly replies = new Map<
    string | number,
    {
      upstream: StreamableHTTPClientTransport
      resolve: (message: JSONRPCMessage) => void
      reject: (error: Error) => void
    }
  >()

  constructor(
    private readonly stdio: Pick<StdioServerTransport, 'onmessage' | 'start' | 'send' | 'close'>,
    private readonly first: HttpConnection,
    private readonly connect: Connect,
    private readonly createTransport: (
      connection: HttpConnection
    ) => StreamableHTTPClientTransport = (connection) =>
      new StreamableHTTPClientTransport(new URL(connection.url), {
        requestInit: { headers: connection.headers }
      })
  ) {}

  async run(ended: Promise<void> = waitForShutdown()): Promise<void> {
    this.install(await this.create(this.first))
    this.stdio.onmessage = (message) => {
      // The handshake goes in order; everything after it goes as it comes, so a long call never
      // holds up a cancellation.
      if (isInitialize(message) || isInitialized(message)) {
        this.handshake = this.handshake.then(() => this.forward(message))
      } else {
        void this.handshake.then(() => this.forward(message))
      }
    }
    await this.stdio.start()
    await ended
    const upstream = this.upstream
    this.upstream = null
    if (upstream) {
      this.failPendingFor(upstream, new Error('The MCP bridge closed.'))
      await upstream.terminateSession().catch(() => {})
      await upstream.close().catch(() => {})
    }
    await this.stdio.close()
  }

  private async create(connection: HttpConnection): Promise<StreamableHTTPClientTransport> {
    const upstream = this.createTransport(connection)
    upstream.onmessage = (message) => this.fromServer(upstream, message)
    // Transient GET SSE or sibling POST errors fire onerror without closing healthy in-flight POSTs.
    upstream.onerror = () => {}
    upstream.onclose = () => this.failPendingFor(upstream, new Error('The MCP connection closed.'))
    await upstream.start()
    return upstream
  }

  /** Messages go to `upstream` from now on; only a session whose handshake is done gets here. */
  private install(upstream: StreamableHTTPClientTransport): void {
    const previous = this.upstream
    this.upstream = upstream
    this.generation += 1
    if (previous) {
      this.failPendingFor(previous, new Error('The MCP session was replaced.'))
      void previous.close().catch(() => {})
    }
  }

  private failPendingFor(upstream: StreamableHTTPClientTransport, error: unknown): void {
    for (const [id, owner] of this.pending) {
      if (owner !== upstream || this.sending.has(id)) {
        continue
      }
      this.pending.delete(id)
      this.sendError(id, error)
    }
    for (const [id, entry] of this.replies) {
      if (entry.upstream !== upstream) {
        continue
      }
      this.replies.delete(id)
      entry.reject(error instanceof Error ? error : new Error(String(error)))
    }
  }

  private fromServer(upstream: StreamableHTTPClientTransport, message: JSONRPCMessage): void {
    const id = 'id' in message ? message.id : undefined
    const answer = id !== undefined && !('method' in message)
    const reply = answer ? this.replies.get(id) : undefined
    if (reply) {
      this.replies.delete(id!)
      reply.resolve(message)
      return
    }
    if (answer && typeof id === 'string' && id.startsWith(RECONNECT_ID)) {
      // A replayed handshake's answer after it timed out: the agent never sent that id.
      return
    }
    if (answer && !this.pending.delete(id!)) {
      // Already answered or failed on disconnect/replacement: never emit a duplicate reply.
      return
    }
    const version =
      'result' in message && id === this.initialize?.id ? message.result.protocolVersion : undefined
    if (typeof version === 'string') {
      upstream.setProtocolVersion(version)
    }
    void this.stdio.send(message).catch(() => {})
  }

  private async sendOver(
    upstream: StreamableHTTPClientTransport,
    message: JSONRPCMessage
  ): Promise<void> {
    if (!isRequest(message)) {
      await upstream.send(message)
      return
    }
    this.pending.set(message.id, upstream)
    this.sending.add(message.id)
    try {
      await upstream.send(message)
    } catch (error) {
      if (this.pending.get(message.id) === upstream) {
        this.pending.delete(message.id)
      }
      throw error
    } finally {
      this.sending.delete(message.id)
    }
  }

  private async forward(message: JSONRPCMessage): Promise<void> {
    if (isInitialize(message) && isRequest(message)) {
      this.initialize = message
    }
    if (isInitialized(message)) {
      this.initialized = true
    }
    const cancelledId = cancelledRequestId(message)
    if (cancelledId !== null) {
      this.pending.delete(cancelledId)
    }
    // A message that comes in while the session is being replaced waits for the new one.
    await this.reopening?.catch(() => {})
    const current = this.upstream
    if (!current) {
      this.fail(message, new Error('The MCP connection closed.'))
      return
    }
    const sentOn = this.generation
    try {
      await this.sendOver(current, message)
      return
    } catch (error) {
      // Sent again only when the server provably never ran it: a call cut off mid-answer may have
      // done its work, and running it twice could do it twice.
      if (!neverReachedServer(error)) {
        this.fail(message, error)
        return
      }
    }
    try {
      if (this.generation === sentOn) {
        this.reopening ??= this.reopen(message).finally(() => {
          this.reopening = null
        })
      }
      await this.reopening
      if (!this.upstream) {
        throw new Error('The MCP connection closed.')
      }
      await this.sendOver(this.upstream, message)
    } catch (error) {
      this.fail(message, error)
    }
  }

  private sendError(id: string | number, error: unknown): void {
    const message = error instanceof Error ? error.message : String(error)
    void this.stdio.send({ jsonrpc: '2.0', id, error: { code: -32000, message } }).catch(() => {})
  }

  private fail(message: JSONRPCMessage, error: unknown): void {
    if (isRequest(message)) {
      this.sendError(message.id, error)
    }
  }

  private async reopen(failed: JSONRPCMessage): Promise<void> {
    const connection = await this.connect()
    if (!connection.on || !('url' in connection)) {
      throw new Error('This server is no longer on for this session.')
    }
    const upstream = await this.create(connection)
    try {
      if (this.initialize && failed !== this.initialize) {
        await this.replayHandshake(upstream, this.initialize)
      }
    } catch (error) {
      // The old session stays in place, so the next message fails the same way and tries again.
      await upstream.close().catch(() => {})
      throw error
    }
    this.install(upstream)
  }

  /** The agent's own handshake, again on the new session; its answer stays here. */
  private async replayHandshake(
    upstream: StreamableHTTPClientTransport,
    handshake: JSONRPCMessage & { id: string | number }
  ): Promise<void> {
    const id = `${RECONNECT_ID}${this.generation + 1}`
    let timer: ReturnType<typeof setTimeout> | undefined
    const answered = new Promise<JSONRPCMessage>((resolve, reject) => {
      this.replies.set(id, { upstream, resolve, reject })
      timer = setTimeout(
        () => reject(new Error('The server didn’t answer after Orca restarted.')),
        HANDSHAKE_TIMEOUT_MS
      )
    })
    let answer: JSONRPCMessage
    try {
      await upstream.send({ ...handshake, id })
      answer = await answered
    } finally {
      clearTimeout(timer)
      this.replies.delete(id)
    }
    if ('error' in answer) {
      throw new Error(answer.error.message || 'The server rejected the replayed handshake.')
    }
    const version = 'result' in answer ? answer.result.protocolVersion : undefined
    if (typeof version === 'string') {
      upstream.setProtocolVersion(version)
    }
    if (this.initialized) {
      await upstream.send({ jsonrpc: '2.0', method: 'notifications/initialized' })
    }
  }
}
