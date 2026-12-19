// One command server Orca runs once on the host for every agent session that uses it. Orca is the
// child's only MCP client; each agent's MCP session over the relay gets its own server end that
// answers initialize from the child's own and passes every other request and notification through.
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { spawnProcess } from '@orca/process-host'
import type { PipedProcessSpec } from '@orca/process-host/process-spec'
import {
  forceTerminateProcessTree,
  signalProcessTree
} from '@orca/process-host/process-tree-termination'
import {
  ErrorCode,
  isInitializeRequest,
  LoggingMessageNotificationSchema,
  McpError,
  ResourceUpdatedNotificationSchema,
  ResultSchema,
  type InitializeResult,
  type JSONRPCRequest,
  type LoggingLevel,
  type Notification,
  type Request,
  type Result
} from '@modelcontextprotocol/sdk/types.js'
import type { RequestHandlerExtra } from '@modelcontextprotocol/sdk/shared/protocol.js'
import { ChildStdioMcpTransport, logChildStderr } from './child-stdio-mcp-transport'
import { prepareLinuxFdClosingLaunch } from '../../daemon/launch/daemon-fd-closing-exec'
import { answerNoSession, answerSessionGone, cut } from './shared-mcp-http-answers'
import { SharedMcpResourceSubscriptions } from './shared-mcp-resource-subscriptions'
import { abortAll, initializeChild, McpPeer, minLoggingLevel } from './shared-mcp-peer'
import {
  closeAgentSession,
  evictIdleSessionsOverCap,
  openAgentSession,
  serveAgentSession,
  type AgentSession
} from './shared-mcp-session'

/** What starts the child: an absolute program, its args and env, run in the user's home. */
export type SharedMcpLaunch = {
  program: string
  args: readonly string[]
  env: Record<string, string>
  cwd: string
}

// `npx -y` fetches the package on its first run.
const START_TIMEOUT_MS = 120_000
// Each agent keeps its own (shorter) limit; this only stops a call nobody is waiting on any more.
const CALL_TIMEOUT_MS = 30 * 60_000
const STOP_GRACE_MS = 2_000

type ToolCall = { session: AgentSession; extra: RequestHandlerExtra<Request, Notification> }

/** The child couldn't be started, or didn't answer initialize. */
export class SharedMcpStartFailed extends Error {
  constructor(readonly reason: unknown) {
    super(reason instanceof Error ? reason.message : String(reason))
  }
}

export class SharedMcpProcess {
  /** Settles once the child answered initialize; rejects when it couldn't start. */
  readonly ready: Promise<void>
  private readonly client = new McpPeer()
  /** The child's answer to Orca's initialize, which every agent session is introduced with. */
  private child: InitializeResult | null = null
  private readonly sessions = new Map<string, AgentSession>()
  /** Tool calls waiting on the child, so a request it sends mid-call can reach that call's agent. */
  private readonly toolCalls = new Set<ToolCall>()
  private readonly subscriptions = new SharedMcpResourceSubscriptions((id) => this.sessions.has(id))
  private process: ChildProcessWithoutNullStreams | null = null
  /** Settles once its child has exited, or at once if it never started one. */
  exited: Promise<void> = Promise.resolve()
  /** Initializes waiting for the child; it isn't stopped as unused while one waits. */
  private waiting = 0
  private stopped = false
  private childLogLevel: LoggingLevel | null = null

  constructor(
    readonly name: string,
    /** The command, args and env it was started with; a change starts a new one. */
    readonly fingerprint: string,
    prepare: () => Promise<SharedMcpLaunch>,
    /** Once, when it stops for any reason, so its owner forgets it. */
    private readonly onStopped: (process: SharedMcpProcess) => void,
    private readonly spawn: (
      spec: PipedProcessSpec
    ) => ChildProcessWithoutNullStreams = spawnProcess
  ) {
    this.client.fallbackNotificationHandler = async (notification) => {
      // List changes and log lines go to every agent using it, a log line only to those whose
      // `logging/setLevel` lets it through; a resource's update only to the sessions subscribed to it.
      const log = LoggingMessageNotificationSchema.safeParse(notification)
      const updated = ResourceUpdatedNotificationSchema.safeParse(notification)
      const to = updated.success ? this.subscriptions.subscribers(updated.data.params.uri) : null
      for (const [id, session] of this.sessions) {
        if ((to && !to.has(id)) || (log.success && !session.wants(log.data.params.level))) {
          continue
        }
        void session.server.notification(notification).catch(() => {})
      }
    }
    this.client.fallbackRequestHandler = async ({ method, params }, extra) => {
      if (method !== 'elicitation/create') {
        throw new McpError(ErrorCode.MethodNotFound, `Orca doesn't relay ${method}`)
      }
      // The child can't say which call asks, so only a lone waiting call's agent may answer.
      const [call, ...others] = this.toolCalls
      if (!call || others.length > 0 || !call.session.capabilities()?.elicitation) {
        throw new McpError(
          ErrorCode.InvalidRequest,
          'No single agent that supports elicitation is waiting on this server'
        )
      }
      return call.extra.sendRequest({ method, ...(params ? { params } : {}) }, ResultSchema, {
        signal: AbortSignal.any([extra.signal, call.extra.signal]),
        timeout: CALL_TIMEOUT_MS
      })
    }
    this.client.onerror = (error) => {
      if (!this.stopped) {
        const label = error instanceof Error ? error.name : 'unknown'
        console.warn(`[mcp-servers] ${this.name}'s shared process transport error (${label})`)
      }
    }
    this.client.onclose = () => this.stop(false, false)
    this.ready = this.start(prepare)
    this.ready.catch(() => this.stop(false, false))
  }

  /**
   * One agent request; `body` is the parsed POST body. An unknown session id gets 404, so its agent
   * starts over. False when it stopped while an initialize waited, unanswered, for a new one.
   */
  async handle(req: IncomingMessage, res: ServerResponse, body: unknown, normalize?: boolean) {
    const sessionId = req.headers['mcp-session-id']
    if (typeof sessionId === 'string') {
      const session = this.sessions.get(sessionId)
      if (session) {
        await serveAgentSession(session, req, res, body, () => this.stopped, normalize)
      } else {
        answerSessionGone(res)
      }
      return true
    }
    if (req.method !== 'POST' || !isInitializeRequest(body)) {
      answerNoSession(res)
      return true
    }
    if (this.stopped) {
      return false
    }
    // Held until its session is in, so the last other session ending meanwhile can't stop the child.
    this.waiting += 1
    try {
      try {
        await this.ready
      } catch (error) {
        if (this.stopRequested && !this.startFailure) {
          return false
        }
        throw new SharedMcpStartFailed(error)
      }
      if (this.startFailure) {
        throw new SharedMcpStartFailed(this.startFailure.error)
      }
      if (this.stopped || !this.child) {
        return false
      }
      // An agent that gave up while the child started opens no session.
      if (!cut(res)) {
        const session = await this.open(this.child)
        await serveAgentSession(session, req, res, body, () => this.stopped, normalize)
        if (session.transport.sessionId === undefined) {
          // The initialize was refused, so no session started.
          void session.server.close()
        }
      }
      return true
    } finally {
      this.waiting -= 1
      this.stopIfUnused()
    }
  }

  private startFailure: { error: unknown } | null = null
  private stopRequested = false

  /** Ends every agent's session and the child; `now` kills it at once (Orca is quitting). */
  stop(now = false, requested = true): void {
    if (this.stopped) {
      if (now && this.process) {
        void signalProcessTree(this.process, 'SIGKILL')
      }
      return
    }
    this.stopped = true
    this.stopRequested = requested
    for (const session of this.sessions.values()) {
      closeAgentSession(session)
    }
    this.sessions.clear()
    void this.client.close()
    // The whole tree, even once the root exited: a wrapper such as `npx` can leave its server behind.
    const child = this.process
    if (child) {
      void signalProcessTree(child, now ? 'SIGKILL' : 'SIGTERM')
      if (!now) {
        setTimeout(() => void forceTerminateProcessTree(child), STOP_GRACE_MS).unref()
      }
    }
    this.onStopped(this)
  }

  private async start(prepare: () => Promise<SharedMcpLaunch>): Promise<void> {
    try {
      const launch = await prepareLinuxFdClosingLaunch(prepare)
      if (this.stopped) {
        return
      }
      const child = this.spawn({
        ...launch,
        stdio: 'pipe',
        // Its own process group on POSIX, so stopping it takes `npx`'s children too.
        detached: process.platform !== 'win32',
        timeoutMs: null
      })
      this.process = child
      this.exited = new Promise((resolve) => child.once('close', () => resolve()))
      logChildStderr(this.name, child)
      child.once('error', (error) => {
        console.warn(`[mcp-servers] ${this.name}'s shared process failed to start`, error)
      })
      child.once('exit', (code, signal) => {
        // Its stdout ending usually stops it just before this; that wasn't Orca's request.
        if (!this.stopRequested) {
          const reason = `${this.name}'s shared process exited (${signal ?? code})`
          console.warn(`[mcp-servers] ${reason}`)
          if (!this.child) {
            this.startFailure ??= { error: new Error(reason) }
          }
          this.stop(false, false)
        }
      })
      const transport = new ChildStdioMcpTransport(child)
      this.child = await initializeChild(this.client, transport, START_TIMEOUT_MS)
    } catch (error) {
      if (this.stopRequested) {
        return
      }
      this.startFailure = { error }
      throw error
    }
  }

  private open(child: InitializeResult): Promise<AgentSession> {
    return openAgentSession(child, {
      onInitialized: (id, session) => {
        this.sessions.set(id, session)
        evictIdleSessionsOverCap(this.sessions)
      },
      onSetLevel: () => this.syncChildLogLevel(),
      onRequest: (session, request, extra) => this.forward(session, request, extra),
      onClose: (session) => this.ended(session)
    })
  }

  private async syncChildLogLevel(): Promise<void> {
    if (this.stopped || !this.child?.capabilities.logging) {
      return
    }
    const target = minLoggingLevel([...this.sessions.values()].map((session) => session.logLevel()))
    if (target === null || target === this.childLogLevel) {
      return
    }
    const previous = this.childLogLevel
    this.childLogLevel = target
    try {
      await this.client.request(
        { method: 'logging/setLevel', params: { level: target } },
        ResultSchema
      )
    } catch (error) {
      if (this.childLogLevel === target) {
        this.childLogLevel = previous
      }
      throw error
    }
  }

  private forward(
    session: AgentSession,
    request: JSONRPCRequest,
    extra: RequestHandlerExtra<Request, Notification>
  ): Promise<Result> {
    const httpSignal = session.requestAborts.get(extra.requestId)?.signal
    const signal = httpSignal ? AbortSignal.any([extra.signal, httpSignal]) : extra.signal
    // A call its agent cancelled gets no reply, so its response stream ends here instead, even
    // while it waits on a resource's first subscribe.
    const cancelled = (): void => session.transport.closeSSEStream(extra.requestId)
    signal.addEventListener('abort', cancelled, { once: true })
    const call: ToolCall | null = request.method === 'tools/call' ? { session, extra } : null
    if (call) {
      this.toolCalls.add(call)
    }
    const reply =
      this.subscriptions.forward(
        request,
        session.transport.sessionId ?? '',
        () => this.send(request, extra, undefined),
        { signal, unsubscribe: (uri) => this.unsubscribeChild(uri) }
      ) ?? this.send(request, extra, signal)
    return reply.finally(() => {
      signal.removeEventListener('abort', cancelled)
      if (call) {
        this.toolCalls.delete(call)
      }
    })
  }

  /** An agent's request, sent on to the child as Orca's own; its progress and cancel go along. */
  private send(
    { method, params }: JSONRPCRequest,
    extra: RequestHandlerExtra<Request, Notification>,
    signal: AbortSignal | undefined
  ): Promise<Result> {
    const token = params?._meta?.progressToken
    return this.client.request({ method, ...(params ? { params } : {}) }, ResultSchema, {
      ...(signal ? { signal } : {}),
      timeout: CALL_TIMEOUT_MS,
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

  private ended(session: AgentSession): void {
    clearTimeout(session.expiry)
    abortAll(session.requestAborts)
    const id = session.transport.sessionId
    if (id !== undefined && this.sessions.get(id) === session) {
      this.sessions.delete(id)
      for (const uri of this.subscriptions.release(id)) {
        this.unsubscribeChild(uri)
      }
    }
    this.stopIfUnused()
    if (!this.stopped) {
      void this.syncChildLogLevel().catch(() => {})
    }
  }

  private unsubscribeChild(uri: string): void {
    void this.client
      .request({ method: 'resources/unsubscribe', params: { uri } }, ResultSchema)
      .catch(() => {})
  }

  /** The last agent's session ended: nothing else uses the child. */
  private stopIfUnused(): void {
    if (this.sessions.size === 0 && this.waiting === 0) {
      this.stop()
    }
  }
}
