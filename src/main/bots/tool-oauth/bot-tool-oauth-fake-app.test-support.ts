// A fake MCP app on 127.0.0.1 that is also its own authorization server, for the sign-in tests.
import { createHash } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { z } from 'zod'
import {
  clientDocumentAllows,
  namesClientDocument
} from './bot-tool-oauth-client-metadata.test-support'

export type Hit = {
  method: string
  path: string
  body: URLSearchParams | Record<string, unknown> | null
  authorization?: string
}

/** An MCP app on 127.0.0.1 that is also its own authorization server. */
export class FakeApp {
  server!: Server
  base = ''
  hits: Hit[] = []
  metadata: Record<string, unknown> = {}
  challenges = new Map<string, string>()
  /** Answers the next token request instead of the normal flow. */
  tokenAnswer: ((params: URLSearchParams) => Promise<[number, unknown]>) | null = null
  issued = 0
  rotate = true
  /** How `/register` treats a requested scope: kept, dropped from the answer, refused, or required. */
  registrationScope: 'keep' | 'ignore' | 'refuse' | 'require' = 'keep'
  /** The scope `/register` answers with for a client that names none. */
  defaultScope = ''
  /** Tokens revoked so far; each ends its own grant only (RFC 7009). */
  revokedTokens = new Set<string>()
  /** Rejects an authorize request for any scope the client wasn't registered with. */
  bindScopes = false
  registeredScope = ''
  /** Answers `/register` with 400 when the client asks for a grant type the server doesn't offer. */
  rejectUnknownGrants = false
  /** Whether the token endpoint ever issues a refresh token. */
  refreshTokens = true
  /** The authorization server its resource metadata names; its own origin when empty. */
  authorizationServer = ''
  /** When set, authenticated `POST /mcp` answers MCP `initialize` with these `serverInfo.icons`. */
  initializeIcons: Record<string, unknown>[] | null = null
  /** Whether authenticated `initialize` answers with JSON or an SSE stream. */
  initializeFormat: 'json' | 'sse' = 'json'
  /** Keeps the SSE `initialize` stream open after the first event until the client disconnects. */
  keepSseOpen = false
  /** Static files served from arbitrary paths (e.g. `/icon.png`), optionally awaiting a gate. */
  assets = new Map<
    string,
    { contentType: string; body: Uint8Array | string; wait?: () => Promise<void> }
  >()

  async start(): Promise<void> {
    this.server = createServer((req, res) => void this.handle(req, res))
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve))
    const address = this.server.address()
    this.base = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`
    this.metadata = {
      issuer: this.base,
      authorization_endpoint: `${this.base}/authorize`,
      token_endpoint: `${this.base}/token`,
      registration_endpoint: `${this.base}/register`,
      revocation_endpoint: `${this.base}/revoke`,
      response_types_supported: ['code'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      scopes_supported: ['read', 'offline_access'],
      authorization_response_iss_parameter_supported: true
    }
  }

  get url(): string {
    return `${this.base}/mcp`
  }

  /** What the user's browser does after approving: the code for this authorization URL. */
  approve(authorizationUrl: string): string {
    const url = new URL(authorizationUrl)
    if (
      namesClientDocument(url.searchParams) &&
      !clientDocumentAllows(url.searchParams, 'authorization_code')
    ) {
      throw new Error('invalid_client')
    }
    if (this.bindScopes) {
      const registered = new Set(this.registeredScope.split(' ').filter(Boolean))
      const asked = (url.searchParams.get('scope') ?? '').split(' ').filter(Boolean)
      if (!asked.every((scope) => registered.has(scope))) {
        throw new Error('invalid_scope')
      }
    }
    const code = `code-${this.challenges.size + 1}`
    this.challenges.set(code, url.searchParams.get('code_challenge') ?? '')
    return code
  }

  hitsTo(path: string): Hit[] {
    return this.hits.filter((hit) => hit.path === path)
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const chunks: Buffer[] = []
    for await (const chunk of req) {
      chunks.push(Buffer.from(chunk))
    }
    const text = Buffer.concat(chunks).toString('utf8')
    const path = (req.url ?? '').split('?')[0]!
    const body = !text
      ? null
      : req.headers['content-type']?.includes('json')
        ? z.record(z.string(), z.unknown()).parse(JSON.parse(text))
        : new URLSearchParams(text)
    this.hits.push({
      method: req.method ?? '',
      path,
      body,
      ...(typeof req.headers.authorization === 'string'
        ? { authorization: req.headers.authorization }
        : {})
    })
    const json = (status: number, value: unknown, headers: Record<string, string> = {}) => {
      res.writeHead(status, { 'content-type': 'application/json', ...headers })
      res.end(JSON.stringify(value))
    }
    const asset = this.assets.get(path)
    if (asset && req.method === 'GET') {
      if (asset.wait) {
        await asset.wait()
      }
      res.writeHead(200, { 'content-type': asset.contentType })
      res.end(asset.body)
      return
    }
    if (path === '/mcp') {
      if (this.initializeIcons !== null && typeof req.headers.authorization === 'string') {
        const payload = {
          jsonrpc: '2.0',
          id: 1,
          result: {
            protocolVersion: '2025-11-25',
            capabilities: {},
            serverInfo: { name: 'demo', version: '1', icons: this.initializeIcons }
          }
        }
        if (this.initializeFormat === 'sse') {
          res.writeHead(200, { 'content-type': 'text/event-stream' })
          const frame = `event: message\ndata: ${JSON.stringify(payload)}\n\n`
          if (this.keepSseOpen) {
            res.write(frame)
            req.on('close', () => res.end())
          } else {
            res.end(frame)
          }
        } else {
          json(200, payload)
        }
        return
      }
      json(
        401,
        { error: 'unauthorized' },
        {
          'www-authenticate': `Bearer resource_metadata="${this.base}/.well-known/oauth-protected-resource/mcp", scope="read"`
        }
      )
    } else if (path === '/.well-known/oauth-protected-resource/mcp') {
      json(200, {
        resource: this.url,
        authorization_servers: [this.authorizationServer || this.base],
        scopes_supported: ['read']
      })
    } else if (path === '/.well-known/oauth-authorization-server') {
      json(200, this.metadata)
    } else if (path === '/register') {
      const { scope, ...rest } = registration(body)
      if (this.registrationScope === (scope ? 'refuse' : 'require')) {
        json(400, { error: 'invalid_client_metadata' })
        return
      }
      if (this.rejectUnknownGrants) {
        const offered = Array.isArray(this.metadata.grant_types_supported)
          ? this.metadata.grant_types_supported
          : ['authorization_code', 'refresh_token']
        const asked = Array.isArray(rest.grant_types) ? rest.grant_types : []
        if (asked.some((grant) => !offered.includes(grant))) {
          json(400, { error: 'invalid_client_metadata' })
          return
        }
      }
      const keepsScope = this.registrationScope === 'keep' || this.registrationScope === 'require'
      this.registeredScope = (keepsScope && scope) || this.defaultScope
      json(201, {
        ...rest,
        ...(keepsScope && scope ? { scope } : {}),
        ...(!scope && this.defaultScope ? { scope: this.defaultScope } : {}),
        client_id: 'orca-client'
      })
    } else if (path === '/token') {
      const params = form(body)
      if (
        namesClientDocument(params) &&
        !clientDocumentAllows(params, params.get('grant_type') ?? '')
      ) {
        json(401, { error: 'invalid_client' })
        return
      }
      if (this.tokenAnswer) {
        const answer = this.tokenAnswer
        this.tokenAnswer = null
        const [status, value] = await answer(params)
        json(status, value)
        return
      }
      if (params.get('grant_type') === 'authorization_code') {
        const challenge = this.challenges.get(params.get('code') ?? '')
        const verifier = createHash('sha256')
          .update(params.get('code_verifier') ?? '')
          .digest('base64url')
        if (!challenge || challenge !== verifier) {
          json(400, { error: 'invalid_grant' })
          return
        }
        this.challenges.delete(params.get('code')!)
      }
      if (this.revokedTokens.has(params.get('refresh_token') ?? '')) {
        json(400, { error: 'invalid_grant' })
        return
      }
      this.issued += 1
      json(200, {
        access_token: `access-${this.issued}`,
        token_type: 'Bearer',
        expires_in: 3600,
        ...(this.refreshTokens && (this.rotate || params.get('grant_type') === 'authorization_code')
          ? { refresh_token: `refresh-${this.issued}` }
          : {})
      })
    } else if (path === '/revoke') {
      this.revokedTokens.add(form(body).get('token') ?? '')
      res.writeHead(200)
      res.end()
    } else {
      json(404, {})
    }
  }
}

export function form(body: Hit['body']): URLSearchParams {
  if (!(body instanceof URLSearchParams)) {
    throw new Error('expected a form body')
  }
  return body
}

export function registration(body: Hit['body']): Record<string, unknown> & { scope?: string } {
  if (!body || body instanceof URLSearchParams) {
    throw new Error('expected a JSON body')
  }
  return z.looseObject({ scope: z.string().optional() }).parse(body)
}
