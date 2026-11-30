// Orca's loopback relay for bots' HTTP tools: a bot's agent sends each call to 127.0.0.1 with its own
// token, and Orca adds the tool's saved headers or its own sign-in's token and streams it to the
// real server and back. A host list command server Orca runs once is reached through it too.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { resolve } from 'node:path'
import { BoundedMap } from '../../../shared/collections/bounded-map'
import { COMPOSIO_HEADER_SOURCE } from '../../../shared/composio/composio-apps'
import { readComposioKey } from '../../composio/composio-key-store'
import {
  sharedMcpProcesses,
  type RelayProcesses
} from '../../mcp-servers/shared-process/shared-mcp-processes'
import { getMainHttpClient } from '../../network/http-client'
import { onBotToolCredentialEnded, type BotToolCredentialEnded } from '../bot-tool-credential-ended'
import {
  botToolCredentialSource,
  type BotToolCredentialAnswer,
  type BotToolCredentialRequest,
  type BotToolCredentialSource
} from '../tool-oauth/bot-tool-credential-source'
import { RelayAdmission, type RelayCall } from './bot-tool-relay-admission'
import { composioHeaderSource } from './bot-tool-relay-composio'
import {
  MCP_HOST_LIST_RELAY_OWNER,
  relayToolPath,
  type RelayFolders
} from './bot-tool-relay-grants'
import { KeptRelayGrants, type RelayGrantAnswer } from './bot-tool-relay-kept-grants'
import type { ToolRelayKeep } from './bot-tool-relay-fronts'
import { header, readBody, RelayRefusal } from './bot-tool-relay-requests'
import * as answers from './bot-tool-relay-sign-in-answer'
import {
  sendUpstream,
  streamUpstreamResponse,
  refusalProblem,
  type ReadyAnswer,
  type RelayFetch
} from './bot-tool-relay-upstream'

/** Why a call was aborted: the agent hung up, or the tool, its sign-in or the bot went. */
const AGENT_LEFT = Symbol('agent left')
const CREDENTIAL_ENDED = Symbol('credential ended')

type Forwarded = { owner: string; scope: keyof RelayFolders; folder: string; credentialId: string }
const credentialKey = (folder: string, credentialId: string) => `${folder}\0${credentialId}`
const SESSION_ENDED = 'This tool’s session ended. Start a new one.'

export { MCP_HOST_LIST_RELAY_OWNER, relayToolUrl, type RelayFolders } from './bot-tool-relay-grants'

export class BotToolRelay {
  private server: Server | null = null
  private port = 0
  private listening: Promise<number> | null = null
  private stopListeningForEnds: (() => void) | null = null
  /** Tokens, and the daemon-held fronts that agents outliving the app reach the relay by. */
  readonly kept = new KeptRelayGrants(() => this.listen().then(() => this.server))
  /** Which upstream session identity an MCP session was made under, so a changed one starts over. */
  private readonly sessions = new BoundedMap<string, string>({ maxEntries: 1_000 })
  private readonly problems = new BoundedMap<string, string>({ maxEntries: 1_000 })
  private readonly admission = new RelayAdmission()

  constructor(
    private readonly fetchUpstream: RelayFetch,
    private readonly source: BotToolCredentialSource = botToolCredentialSource(),
    /** Read when used: the host list's processes import modules that import this one. */
    private readonly processes: () => RelayProcesses | null = () => null
  ) {}

  /**
   * The relay's address and the owner's token for this run of Orca; starts listening on first use.
   * The token reaches only `folders`, as the owner's latest launch named them.
   */
  grant(
    owner: string,
    folders: RelayFolders,
    /** A chat's launch, whose agent may outlive this app: it gets a daemon-held front when it can. */
    options: { keepFor?: ToolRelayKeep } = {}
  ): Promise<RelayGrantAnswer> {
    const origin = async () => `http://127.0.0.1:${await this.listen()}`
    return this.kept.grant(owner, folders, origin, options.keepFor)
  }

  /** The bot a token was granted to; null once revoked, or for one no kept agent carries. */
  botOf(token: string): string | null {
    const owner = this.kept.of(token)?.owner ?? null
    return owner === MCP_HOST_LIST_RELAY_OWNER ? null : owner
  }

  /** A deleted bot's token stops working and its calls are cut at once; daemons then drop its kept grants. */
  async revoke(botId: string): Promise<void> {
    const dropped = this.kept.revoke(botId)
    this.admission.abortWhere((call) => call.botId === botId, CREDENTIAL_ENDED)
    await dropped
  }

  /** Why the tool's server last refused, for the Tools row; null when it hasn't. */
  lastProblem(folder: string, credentialId: string): string | null {
    return this.problems.peek(credentialKey(resolve(folder), credentialId)) ?? null
  }

  /** Stops listening, drops open calls, and forgets every token, session and problem. */
  close(): void {
    this.kept.close()
    this.processes()?.close()
    this.admission.abortWhere(() => true, CREDENTIAL_ENDED)
    this.stopListeningForEnds?.()
    this.stopListeningForEnds = null
    this.server?.closeAllConnections()
    this.server?.close()
    this.server = null
    this.port = 0
    this.listening = null
    this.sessions.clear()
    this.problems.clear()
  }

  private listen(): Promise<number> {
    this.listening ??= new Promise<number>((resolveListening, reject) => {
      const server = createServer((req, res) => {
        void this.handle(req, res)
      })
      // Streams stay open as long as the tool keeps them; only slow request headers are cut.
      server.requestTimeout = 0
      server.headersTimeout = 10_000
      server.once('error', (error) => {
        this.listening = null
        reject(error)
      })
      server.listen(0, '127.0.0.1', () => {
        const address = server.address()
        server.unref()
        this.server = server
        this.port = address && typeof address === 'object' ? address.port : 0
        this.stopListeningForEnds ??= onBotToolCredentialEnded((ended) => this.ended(ended))
        resolveListening(this.port)
      })
    })
    return this.listening
  }

  /** A removed tool, a replaced or signed-out sign-in: its calls and streams stop, its sessions go. */
  private ended({ folder, credentialId }: BotToolCredentialEnded): void {
    const key = credentialKey(folder, credentialId)
    this.admission.abortWhere((call) => call.credentialKey === key, CREDENTIAL_ENDED)
    for (const session of this.sessions.keys()) {
      if (session.startsWith(`${key}\0`)) {
        this.sessions.delete(session)
      }
    }
    this.problems.delete(key)
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let call: RelayCall | null = null
    let label = ''
    try {
      // A browser page can reach loopback too; Orca's agents send no Origin and name this address.
      if (!this.kept.answers(req, res, this.port) || req.headers.origin !== undefined) {
        throw new RelayRefusal(403, 'Not allowed.')
      }
      const match = relayToolPath(req.url ?? '')
      if (!match) {
        throw new RelayRefusal(404, 'Not found.')
      }
      const method = req.method ?? ''
      if (!['POST', 'GET', 'DELETE'].includes(method)) {
        throw new RelayRefusal(405, 'Method not allowed.')
      }
      const grant = await this.kept.bearer(req)
      if (!grant) {
        throw new RelayRefusal(401, 'This tool needs the bot’s Orca token.')
      }
      const folder = grant.folders[match.scope]
      if (!folder) {
        throw new RelayRefusal(404, 'This token has no such tool.')
      }
      const entry = match.process === undefined ? match.credentialId : `process:${match.process}`
      label = `${grant.owner} ${entry} ${method}`
      // Counted before any wait for a token, so slow refreshes can't pile up calls. Every non-bot
      // session shares the host's token, so only this computer's limits bound its calls.
      const shared = grant.owner === MCP_HOST_LIST_RELAY_OWNER
      const key = credentialKey(folder, entry)
      call = this.kept.admitThroughFront(req, res, () =>
        this.admission.admit(grant.owner, method, key, !shared, match.process !== undefined)
      )
      if (!call) {
        throw new RelayRefusal(429, 'Too many tool calls at once.')
      }
      const { abort } = call
      res.on('close', () => {
        if (!res.writableFinished) {
          abort.abort(AGENT_LEFT)
        }
      })
      const { credentialId, process: serverId } = match
      if (serverId === undefined) {
        const forwarded = { owner: grant.owner, scope: match.scope, folder, credentialId }
        await this.forward(req, res, forwarded, abort.signal)
        return
      }
      // A host list command server Orca runs once: its child answers, not an upstream address.
      const processes = this.processes()
      if (!processes) {
        throw new RelayRefusal(404, 'This token has no such tool.')
      }
      const body = method === 'POST' ? await readBody(req) : undefined
      await processes.handle({ folder, serverId, req, res, body, signal: abort.signal })
    } catch (error) {
      this.fail(res, call?.abort.signal, error, label)
    } finally {
      if (call) {
        this.admission.release(call)
      }
    }
  }

  private fail(
    res: ServerResponse,
    signal: AbortSignal | undefined,
    error: unknown,
    label: string
  ): void {
    const reason: unknown = signal?.aborted ? signal.reason : null
    if (reason === AGENT_LEFT || res.headersSent) {
      // A stream that started is cut, never replayed: the call may already have run.
      res.destroy()
      return
    }
    const refusal =
      reason === CREDENTIAL_ENDED
        ? new RelayRefusal(404, SESSION_ENDED)
        : error instanceof RelayRefusal
          ? error
          : new RelayRefusal(502, 'Orca couldn’t reach this tool’s server.')
    if (refusal.status >= 500 && label) {
      console.warn(`[bot-tool-relay] ${label} failed: ${refusal.message}`)
    }
    res.writeHead(refusal.status, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ error: refusal.message }))
  }

  private async forward(
    req: IncomingMessage,
    res: ServerResponse,
    { owner, scope, folder, credentialId }: Forwarded,
    signal: AbortSignal
  ): Promise<void> {
    const body = req.method === 'POST' ? await readBody(req) : undefined
    const key = credentialKey(folder, credentialId)
    const request = { host: 'local', folder, credentialId, signal } as const
    let answer = await this.ask(request)
    let upstream: Response
    for (let tries = 1; ; tries += 1) {
      if (answer.kind === 'sign-in-needed') {
        answers.answerSignInNeeded(req, res, body)
        return
      }
      if (answer.kind === 'unavailable') {
        answers.answerUnavailable(req, res, body)
        return
      }
      if (answer.kind === 'missing' || answer.kind === 'unreadable' || answer.kind === 'lost') {
        return answers.answerToolGone(req, res, body, scope, answer.kind)
      }
      this.checkSession(req, key, answer)
      upstream = await sendUpstream(this.fetchUpstream, req, answer, body, signal)
      // Only Orca's own sign-in can renew a refused token; saved headers are passed on as refused.
      if (upstream.status !== 401 || answer.bearer === undefined) {
        break
      }
      await upstream.body?.cancel()
      if (tries === 2) {
        // A token fresh from the app was refused too: only a new sign-in helps.
        answers.answerSignInNeeded(req, res, body)
        return
      }
      answer = await this.ask({ ...request, rejected: answer.bearer })
    }
    const label = `${owner} ${credentialId} ${req.method}`
    await this.relayResponse(req, res, key, label, answer, upstream, signal)
  }

  /**
   * The source's answer; one that fails outright is a call that can't go through now. A call cut
   * while it waited (agent gone, tool removed) answers as cut, whatever the source said.
   */
  private async ask(request: BotToolCredentialRequest): Promise<BotToolCredentialAnswer> {
    let answer: BotToolCredentialAnswer
    try {
      answer = await this.source(request)
    } catch {
      answer = { kind: 'unavailable' }
    }
    request.signal.throwIfAborted()
    return answer
  }

  /** A session the relay never saw under this upstream identity has to start over. */
  private checkSession(req: IncomingMessage, key: string, answer: ReadyAnswer): void {
    const sessionId = header(req, 'mcp-session-id')
    if (!sessionId) {
      return
    }
    const known = this.sessions.get(`${key}\0${sessionId}`)
    // Saved headers adopt an unknown session as today; a sign-in never does, so one made under an
    // ended sign-in can't come back under the next. MCP clients start a new session on 404.
    const stale = known === undefined ? answer.bearer !== undefined : known !== answer.session
    if (stale) {
      throw new RelayRefusal(404, SESSION_ENDED)
    }
  }

  private async relayResponse(
    req: IncomingMessage,
    res: ServerResponse,
    key: string,
    label: string,
    answer: ReadyAnswer,
    upstream: Response,
    signal: AbortSignal
  ): Promise<void> {
    if (upstream.status >= 300 && upstream.status < 400) {
      await upstream.body?.cancel()
      throw new RelayRefusal(
        502,
        'The tool’s server redirected; Orca won’t send its saved values elsewhere.'
      )
    }
    if (upstream.status === 401 || upstream.status === 403) {
      this.problems.set(key, refusalProblem(upstream, answer))
      console.warn(`[bot-tool-relay] ${label} ${upstream.status}`)
    } else if (upstream.ok) {
      this.problems.delete(key)
    }
    const sessionId = header(req, 'mcp-session-id')
    const returned = upstream.headers.get('mcp-session-id')
    if (returned) {
      this.sessions.set(`${key}\0${returned}`, answer.session)
    }
    if (req.method === 'DELETE' && sessionId && upstream.ok) {
      this.sessions.delete(`${key}\0${sessionId}`)
    }
    await streamUpstreamResponse(res, upstream, signal)
  }
}

/** The relay for this process; upstream calls follow Orca's proxy settings. */
export const botToolRelay = new BotToolRelay(
  (url, init) => getMainHttpClient().fetch(url, init),
  botToolCredentialSource({ [COMPOSIO_HEADER_SOURCE]: composioHeaderSource(readComposioKey) }),
  () => sharedMcpProcesses
)
