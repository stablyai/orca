import type { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js'
import { normalizeMcpToolsListResult } from '#shared/mcp-servers/mcp-antigravity-schema'
import { errorMessage } from '#shared/errors/error-message'
import {
  cancelledRequestId,
  createHttpTransport,
  deadline,
  HANDSHAKE_TIMEOUT_MS,
  isInitialize,
  isInitialized,
  isRequest,
  neverReachedServer,
  RECONNECT_ID,
  TERMINATE_SESSION_TIMEOUT_MS,
  terminateSessionWithTimeout,
  waitForShutdown,
  type Connect,
  type HttpConnection,
  type UpstreamTransport
} from './mcp-http-bridge-protocol'

export type { Connect, UpstreamTransport } from './mcp-http-bridge-protocol'

const CONNECTION_CLOSED = 'The MCP connection closed.'

/**
 * stdio to a Streamable HTTP server. When a send fails (Orca restarted, so its relay moved and its
 * token changed, or the server dropped the session), it asks the host again, replays the agent's
 * handshake on a fresh session and sends the message once more.
 */
export class HttpBridge {
  private upstream: UpstreamTransport | null = null
  private reopeningUpstream: UpstreamTransport | null = null
  private closed = false
  private generation = 0
  private reopening: Promise<void> | null = null
  private handshake: Promise<void> = Promise.resolve()
  private initialize: (JSONRPCMessage & { id: string | number }) | null = null
  private initialized = false
  private readonly pending = new Map<
    string | number,
    { upstream: UpstreamTransport | null; sending: JSONRPCMessage | null; normalize: boolean }
  >()
  /** Sessions being ended on their server; shutdown waits for them. */
  private readonly ending = new Map<UpstreamTransport, Promise<void>>()
  /** Replayed handshakes still being sent: a session has no id to end until the server answers. */
  private readonly opening = new Map<UpstreamTransport, Promise<void>>()
  private readonly replies = new Map<
    string | number,
    {
      upstream: UpstreamTransport
      resolve: (message: JSONRPCMessage) => void
      reject: (error: Error) => void
    }
  >()

  constructor(
    private readonly stdio: Pick<StdioServerTransport, 'onmessage' | 'start' | 'send' | 'close'> & {
      onerror?: StdioServerTransport['onerror']
    },
    private readonly first: HttpConnection,
    private readonly connect: Connect,
    private readonly createTransport: (
      connection: HttpConnection
    ) => UpstreamTransport = createHttpTransport,
    private readonly terminateSessionTimeoutMs = TERMINATE_SESSION_TIMEOUT_MS,
    private readonly normalizeForAntigravity = false
  ) {}

  async run(ended: Promise<void> = waitForShutdown()): Promise<void> {
    this.install(await this.create(this.first))
    this.stdio.onerror = (error) => console.warn('[mcp-bridge] stdio error:', error)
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
    this.closed = true
    const { upstream, reopeningUpstream } = this
    this.upstream = this.reopeningUpstream = null
    const closeError = new Error('The MCP bridge closed.')
    if (upstream) {
      this.failPendingFor(upstream, closeError)
    }
    if (reopeningUpstream) {
      this.failPendingFor(reopeningUpstream, closeError)
      void this.endSession(reopeningUpstream)
    }
    if (upstream) {
      void this.endSession(upstream)
    }
    await Promise.all(this.ending.values())
    await this.stdio.close()
  }

  /** `close()` only drops the connection: without a DELETE the server keeps the session. */
  private endSession(upstream: UpstreamTransport): Promise<void> {
    // Closing aborts the DELETE too, so a second caller waits for the first.
    const running = this.ending.get(upstream)
    if (running) {
      return running
    }
    const terminate = async (): Promise<void> => {
      if (!upstream.sessionId) {
        // Without its id the DELETE would be skipped; the answer to the handshake brings it.
        await this.opening.get(upstream)?.catch(() => {})
      }
      // Some servers give every session the same id: a DELETE would end the live one too.
      if (upstream.sessionId && upstream.sessionId === this.upstream?.sessionId) {
        return
      }
      await upstream.terminateSession()
    }
    const ended = terminateSessionWithTimeout(terminate, this.terminateSessionTimeoutMs)
      .then(() => upstream.close())
      .catch(() => {})
      .finally(() => this.ending.delete(upstream))
    this.ending.set(upstream, ended)
    return ended
  }

  private async create(connection: HttpConnection): Promise<UpstreamTransport> {
    const upstream = this.createTransport(connection)
    upstream.onmessage = (message) => this.fromServer(upstream, message)
    // Transient GET SSE or sibling POST errors fire onerror without closing healthy in-flight POSTs.
    upstream.onerror = () => {}
    upstream.onclose = () => this.failPendingFor(upstream, new Error(CONNECTION_CLOSED))
    await upstream.start()
    return upstream
  }

  /** Messages go to `upstream` from now on; only a session whose handshake is done gets here. */
  private install(upstream: UpstreamTransport): void {
    if (this.closed) {
      this.failPendingFor(upstream, new Error('The MCP bridge closed.'))
      void this.endSession(upstream)
      return
    }
    const previous = this.upstream
    this.upstream = upstream
    this.generation += 1
    if (previous) {
      if (this.first.onDemand) {
        void this.stdio
          .send({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' })
          .catch(() => {})
      }
      this.failPendingFor(previous, new Error('The MCP session was replaced.'))
      void this.endSession(previous)
    }
  }

  private failPendingFor(upstream: UpstreamTransport, error: unknown): void {
    for (const [id, entry] of this.pending) {
      if (entry.upstream === upstream && !entry.sending) {
        this.pending.delete(id)
        this.sendError(id, error)
      }
    }
    for (const [id, entry] of this.replies) {
      if (entry.upstream === upstream) {
        this.replies.delete(id)
        entry.reject(error instanceof Error ? error : new Error(String(error)))
      }
    }
  }

  private fromServer(upstream: UpstreamTransport, message: JSONRPCMessage): void {
    const id = 'id' in message ? message.id : undefined
    const answer = id !== undefined && !('method' in message)
    // An answer counts only on the session its request went out on: the agent's ids may look like
    // a replayed handshake's, and a timed-out replay can still answer after its session is dropped.
    const reply = answer ? this.replies.get(id) : undefined
    if (reply?.upstream === upstream) {
      this.replies.delete(id!)
      reply.resolve(message)
      return
    }
    const pending = answer ? this.pending.get(id!) : undefined
    if (answer) {
      if (pending?.upstream !== upstream) {
        // Already answered, failed on disconnect/replacement, or not this session's request.
        return
      }
      this.pending.delete(id!)
    } else if (upstream !== this.upstream && upstream !== this.reopeningUpstream) {
      // Only the live or reopening session reaches the agent; shutdown clears both. A reopening
      // session's server requests are fine: the agent's answer waits on `reopening`.
      return
    }
    const version =
      'result' in message && id === this.initialize?.id ? message.result.protocolVersion : undefined
    if (typeof version === 'string') {
      upstream.setProtocolVersion(version)
    }
    const outgoing =
      pending?.normalize && 'result' in message
        ? { ...message, result: normalizeMcpToolsListResult(message.result) }
        : message
    void this.stdio.send(outgoing).catch(() => {})
  }

  private async sendOver(upstream: UpstreamTransport, message: JSONRPCMessage): Promise<void> {
    if (!isRequest(message)) {
      await upstream.send(message)
      return
    }
    const pending = this.pending.get(message.id)
    // Cancellation can remove the request and the agent can reuse its id during either wait.
    if (pending?.sending !== message) {
      return
    }
    pending.upstream = upstream
    try {
      await upstream.send(message, {
        onUnresumableResponseEnd: () => {
          if (this.pending.get(message.id) === pending && pending.upstream === upstream) {
            this.pending.delete(message.id)
            this.sendError(message.id, CONNECTION_CLOSED)
          }
        }
      })
      pending.sending = null
    } catch (error) {
      pending.upstream = null
      throw error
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
    if (isRequest(message)) {
      this.pending.set(message.id, {
        upstream: null,
        sending: message,
        normalize: this.normalizeForAntigravity && message.method === 'tools/list'
      })
    }
    // A message that comes in while the session is being replaced waits for the new one.
    await this.reopening?.catch(() => {})
    if (this.closed) {
      this.fail(message, new Error('The MCP bridge closed.'))
      return
    }
    const current = this.upstream
    if (!current) {
      this.fail(message, new Error(CONNECTION_CLOSED))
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
    if (this.closed) {
      this.fail(message, new Error('The MCP bridge closed.'))
      return
    }
    try {
      if (this.generation === sentOn) {
        this.reopening ??= this.reopen(message).finally(() => {
          this.reopening = null
        })
      }
      await this.reopening
      if (this.closed || !this.upstream) {
        throw new Error(CONNECTION_CLOSED)
      }
      // An approval applies to the session where we checked the underlying tool.
      if (this.first.onDemand && isRequest(message) && message.method === 'tools/call') {
        throw new Error('The server reconnected. Check the tool again before retrying.')
      }
      await this.sendOver(this.upstream, message)
    } catch (error) {
      this.fail(message, error)
    }
  }

  private sendError(id: string | number, error: unknown): void {
    const message = errorMessage(error)
    void this.stdio.send({ jsonrpc: '2.0', id, error: { code: -32000, message } }).catch(() => {})
  }

  private fail(message: JSONRPCMessage, error: unknown): void {
    if (isRequest(message) && this.pending.get(message.id)?.sending === message) {
      this.pending.delete(message.id)
      this.sendError(message.id, error)
    }
  }

  private ensureOpen(): void {
    if (this.closed) {
      throw new Error('The MCP bridge closed.')
    }
  }

  private async reopen(failed: JSONRPCMessage): Promise<void> {
    this.ensureOpen()
    const connection = await this.connect()
    this.ensureOpen()
    if (
      !connection.on ||
      !('url' in connection) ||
      connection.onDemand?.revision !== this.first.onDemand?.revision
    ) {
      throw new Error('This server is no longer on for this session.')
    }
    const upstream = await this.create(connection)
    if (this.closed) {
      await upstream.close().catch(() => {})
      throw new Error('The MCP bridge closed.')
    }
    this.reopeningUpstream = upstream
    try {
      if (this.initialize && failed !== this.initialize) {
        await this.replayHandshake(upstream, this.initialize)
      }
    } catch (error) {
      // The old session stays in place, so the next message fails the same way and tries again.
      // Not awaited: messages wait for this reopen, and a stalled server would hold them.
      void this.endSession(upstream)
      throw error
    } finally {
      if (this.reopeningUpstream === upstream) {
        this.reopeningUpstream = null
      }
    }
    if (this.closed) {
      await this.endSession(upstream)
      throw new Error('The MCP bridge closed.')
    }
    this.install(upstream)
  }

  /** The agent's own handshake, again on the new session; its answer stays here. */
  private async replayHandshake(
    upstream: UpstreamTransport,
    handshake: JSONRPCMessage & { id: string | number }
  ): Promise<void> {
    this.ensureOpen()
    const id = `${RECONNECT_ID}${this.generation + 1}`
    // One deadline for the whole replay: a send that never settles would otherwise hold `reopening`,
    // and every message waiting behind it, for good.
    const { expired, cancel } = deadline(
      HANDSHAKE_TIMEOUT_MS,
      'The server didn’t answer after Orca restarted.'
    )
    const answered = new Promise<JSONRPCMessage>((resolve, reject) => {
      this.replies.set(id, { upstream, resolve, reject })
    })
    // Shutdown rejects this while the send is still in flight, before anything awaits it.
    void answered.catch(() => {})
    const sent = upstream.send(
      { ...handshake, id },
      {
        onUnresumableResponseEnd: () => {
          const reply = this.replies.get(id)
          if (reply?.upstream === upstream) {
            this.replies.delete(id)
            reply.reject(new Error(CONNECTION_CLOSED))
          }
        }
      }
    )
    this.opening.set(upstream, sent)
    try {
      await Promise.race([sent, answered, expired])
      const answer = await Promise.race([answered, expired])
      if ('error' in answer) {
        throw new Error(answer.error.message || 'The server rejected the replayed handshake.')
      }
      const version = 'result' in answer ? answer.result.protocolVersion : undefined
      if (typeof version === 'string') {
        upstream.setProtocolVersion(version)
      }
      if (this.initialized) {
        const notice: JSONRPCMessage = { jsonrpc: '2.0', method: 'notifications/initialized' }
        await Promise.race([upstream.send(notice), expired])
      }
    } finally {
      cancel()
      this.replies.delete(id)
      void sent.catch(() => {}).finally(() => this.opening.delete(upstream))
    }
  }
}
