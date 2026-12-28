// Orca's loopback relay for bots' HTTP tools: a bot's agent sends each call to 127.0.0.1 with its own
// token, and Orca adds the tool's saved headers or its own sign-in's token and streams it to the
// real server and back. A host list command server Orca runs once is reached through it too.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { resolve } from 'node:path'
import { BoundedMap } from '../../../shared/collections/bounded-map'
import { COMPOSIO_HEADER_SOURCE } from '../../../shared/composio/composio-apps'
import { readComposioKey } from '../../composio/composio-key-store'
import * as sharedProcesses from '../../mcp-servers/shared-process/shared-mcp-processes'
import { onBotToolCredentialEnded } from '../tools/bot-tool-credential-ended'
import type { BotToolCredentialEnded } from '../tools/bot-tool-credential-ended'
import * as credentials from '../tool-oauth/bot-tool-credential-source'
import { RelayAdmission, type RelayCall } from './bot-tool-relay-admission'
import { composioHeaderSource } from './bot-tool-relay-composio'
import { forgetPiBotToolsHandoffs } from '../tools/bot-tools-pi'
import * as grants from './bot-tool-relay-grants'
import { KeptRelayGrants, type RelayGrantAnswer } from './bot-tool-relay-kept-grants'
import type { ToolRelayKeep } from './bot-tool-relay-fronts'
import { header, readBody, RelayRefusal } from './bot-tool-relay-requests'
import * as answers from './bot-tool-relay-sign-in-answer'
import { streamRelayUpstreamResponse } from './bot-tool-relay-tools-list-response'
import * as upstreamClient from './bot-tool-relay-upstream'

/** Why a call was aborted: the agent hung up, or the tool, its sign-in or the bot went. */
const AGENT_LEFT = Symbol('agent left')
const CREDENTIAL_ENDED = Symbol('credential ended')

type Forwarded = {
  owner: string
  scope: keyof grants.RelayFolders
  folder: string
  credentialId: string
  normalizeForAntigravity: boolean
}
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
  private readonly hostCalls = new WeakSet<RelayCall>()

  constructor(
    private readonly fetchUpstream: upstreamClient.RelayFetch,
    private readonly source: credentials.BotToolCredentialSource = credentials.botToolCredentialSource(),
    /** Read when used: the host list's processes import modules that import this one. */
    private readonly processes: () => sharedProcesses.RelayProcesses | null = () => null
  ) {}

  /** Current host-MCP revocation generation for `owner`; pass to `grant` to guard async reads. */
  hostRevocationGeneration(owner: string): number {
    return this.kept.hostRevocationGeneration(owner)
  }

  /**
   * The relay's address and the owner's keys for this run of Orca; starts listening on first use.
   * The relay key reaches only `folders`, as the owner's latest launch named them; the identity key
   * reaches nothing and only names the owner.
   */
  grant(
    owner: string,
    folders: grants.RelayFolders,
    /**
     * `keepFor`: a chat's launch, whose agent may outlive this app: it gets a daemon-held front when
     * it can. `hostOnly`: a key that reaches only the host list, for `orca mcp connect`.
     */
    options: { keepFor?: ToolRelayKeep; hostRevocationGeneration?: number; hostOnly?: boolean } = {}
  ): Promise<RelayGrantAnswer> {
    const origin = async () => `http://127.0.0.1:${await this.listen()}`
    const { keepFor, hostRevocationGeneration, hostOnly = false } = options
    return this.kept.grant(owner, folders, origin, keepFor, hostRevocationGeneration, hostOnly)
  }

  /** The bot a relay or identity key names; null once revoked, or for one no kept agent carries. */
  botOf(token: string): string | null {
    const owner = this.kept.ownerOf(token) ?? null
    return owner === grants.MCP_HOST_LIST_RELAY_OWNER ? null : owner
  }

  /** A deleted bot's token stops working and its calls are cut at once; daemons then drop its kept grants. */
  async revoke(botId: string, deleted = false): Promise<void> {
    const dropped = this.kept.revoke(botId, deleted)
    this.admission.abortWhere((call) => call.botId === botId, CREDENTIAL_ENDED)
    await Promise.all([dropped, forgetPiBotToolsHandoffs(botId)])
  }

  /** The bot is being deleted: its keys end and none is minted until `restored`, if its deletion fails. */
  readonly deleted = (botId: string): Promise<void> => this.revoke(botId, true)
  readonly restored = (botId: string): void => this.kept.restored(botId)

  /** Drops host MCP reach from a bot's live tokens and cuts its in-flight host tool calls. */
  async revokeHostMcp(botId: string, _botFolder?: string): Promise<void> {
    this.kept.dropHost(botId)
    this.admission.abortWhere(
      (call) => call.botId === botId && this.hostCalls.has(call),
      CREDENTIAL_ENDED
    )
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
      const match = grants.relayToolPath(req.url ?? '')
      if (!match) {
        throw new RelayRefusal(404, 'Not found.')
      }
      const method = req.method ?? ''
      if (!['POST', 'GET', 'DELETE'].includes(method)) {
        throw new RelayRefusal(405, 'Method not allowed.')
      }
      const grant = await this.kept.bearer(req)
      // The agent may hang up while a front is served; its close already fired, so a call admitted
      // now would hold its front slot forever and still run.
      if (res.closed) {
        return
      }
      if (!grant) {
        throw new RelayRefusal(401, 'This tool needs the bot’s Orca token.')
      }
      const folder =
        match.scope === 'host' && this.kept.isHostRevoked(grant.owner)
          ? undefined
          : grant.folders[match.scope]
      if (!folder) {
        throw new RelayRefusal(404, 'This token has no such tool.')
      }
      const entry = match.process === undefined ? match.credentialId : `process:${match.process}`
      label = `${grant.owner} ${entry} ${method}`
      // Counted before any wait for a token, so slow refreshes can't pile up calls. Every non-bot
      // session shares the host's token, so only this computer's limits bound its calls.
      const shared = grant.owner === grants.MCP_HOST_LIST_RELAY_OWNER
      const key = credentialKey(folder, entry)
      call = this.kept.admitThroughFront(req, res, () =>
        this.admission.admit(grant.owner, method, key, !shared, match.process !== undefined)
      )
      if (!call) {
        throw new RelayRefusal(429, 'Too many tool calls at once.')
      }
      if (match.scope === 'host') {
        this.hostCalls.add(call)
      }
      const { abort } = call
      res.on('close', () => {
        if (!res.writableFinished) {
          abort.abort(AGENT_LEFT)
        }
      })
      if (match.process === undefined) {
        const { scope, credentialId, normalizeForAntigravity } = match
        const target = { owner: grant.owner, scope, folder, credentialId, normalizeForAntigravity }
        await this.forward(req, res, target, abort.signal)
        return
      }
      // A host list command server Orca runs once: its child answers, not an upstream address.
      const processes = this.processes()
      if (!processes) {
        throw new RelayRefusal(404, 'This token has no such tool.')
      }
      const body = method === 'POST' ? await readBody(req) : undefined
      const { process: serverId, normalizeForAntigravity } = match
      const { signal } = abort
      const opts = { folder, serverId, req, res, body, signal, normalizeForAntigravity }
      await processes.handle(opts)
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
  ) {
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
    { owner, scope, folder, credentialId, normalizeForAntigravity }: Forwarded,
    signal: AbortSignal
  ): Promise<void> {
    const body = req.method === 'POST' ? await readBody(req) : undefined
    const key = credentialKey(folder, credentialId)
    const ask = async (
      refusal: { rejected?: string; refusedFresh?: string } = {}
    ): Promise<credentials.BotToolCredentialAnswer> => {
      const next = await this.source({
        host: 'local' as const,
        folder,
        credentialId,
        signal,
        ...refusal
      }).catch(() => ({ kind: 'unavailable' as const }))
      signal.throwIfAborted()
      return next
    }
    const sessionId = header(req, 'mcp-session-id')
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
        const known = this.sessions.get(`${key}\0${sessionId}`)
        // Saved headers adopt an unknown session; a sign-in never does, so ended sessions can't return.
        if (known === undefined ? answer.bearer !== undefined : known !== answer.session) {
          throw new RelayRefusal(404, SESSION_ENDED)
        }
      }
      upstream = await upstreamClient.sendUpstream(this.fetchUpstream, req, answer, body, signal)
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
      this.problems.set(key, upstreamClient.refusalProblem(upstream, answer))
      console.warn(`[bot-tool-relay] ${owner} ${credentialId} ${req.method} ${upstream.status}`)
    } else if (upstream.ok) {
      this.problems.delete(key)
    }
    const returned = upstream.headers.get('mcp-session-id')
    if (returned) {
      this.sessions.set(`${key}\0${returned}`, answer.session)
    }
    if (req.method === 'DELETE' && sessionId && upstream.ok) {
      this.sessions.delete(`${key}\0${sessionId}`)
    }
    await streamRelayUpstreamResponse(req, res, upstream, body, normalizeForAntigravity, signal)
  }
}

/** The relay for this process. */
export const botToolRelay = new BotToolRelay(
  upstreamClient.fetchRelayUpstream,
  credentials.botToolCredentialSource({
    [COMPOSIO_HEADER_SOURCE]: composioHeaderSource(readComposioKey)
  }),
  () => sharedProcesses.sharedMcpProcesses
)
