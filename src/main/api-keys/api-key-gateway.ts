/**
 * Orca's local API key gateway: a plain-http listener on 127.0.0.1 at a random port, started on the
 * first grant. A program under a grant sends its API requests here instead of to the API; main checks
 * the grant, puts the real key in the key's slot, and sends the request on over https (see
 * api-key-grant-use.ts). Plain http is only this inbound leg on loopback; outbound stays https.
 *
 * A browser page can reach loopback too, so a request with an Origin, or naming another Host (DNS
 * rebinding), is refused before anything else; it would also need a grant token, which no page has.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import {
  API_KEY_HTTP_MAX_REQUEST_BYTES,
  API_KEY_HTTP_TIMEOUT_MS,
  type ApiKeyCallFailureStatus,
  type ApiKeyHttpResult
} from '../../shared/api-keys/api-key-call-types'
import type { ApiKeyAgentDeps } from './api-key-agent'
import { loadApiKeyAgentDeps } from './api-key-agent-host'
import { sendThroughGrant } from './api-key-grant-use'
import {
  apiKeyGatewayRefusalStatus,
  apiKeyGatewayResponseHeaders,
  parseApiKeyGatewayPath
} from './api-key-gateway-request'
import { ApiKeyGrants } from './api-key-grants'

/** Says on every refusal that Orca answered, not the API. */
export const API_KEY_GATEWAY_STATUS_HEADER = 'x-orca-key-gateway'
const MAX_IN_FLIGHT_PER_GRANT = 16
const BODY_DEADLINE_MS = 10_000
const GRANT_ENDED =
  'This key grant has ended (its program exited, or it ran out of time). Run the program again with `orca keys run`, or use `orca http --key`.'

class GatewayRefusal extends Error {
  constructor(
    readonly httpStatus: number,
    readonly status: ApiKeyCallFailureStatus | 'grant_ended',
    message: string
  ) {
    super(message)
  }
}

function readCappedBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    const fail = (refusal: GatewayRefusal) => {
      clearTimeout(timer)
      req.removeAllListeners('data')
      req.resume()
      reject(refusal)
    }
    const timer = setTimeout(
      () =>
        fail(new GatewayRefusal(408, 'invalid_request', 'The request took too long to arrive.')),
      BODY_DEADLINE_MS
    )
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > API_KEY_HTTP_MAX_REQUEST_BYTES) {
        fail(new GatewayRefusal(413, 'too_large', 'The request body is over 512 KiB.'))
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      clearTimeout(timer)
      resolve(Buffer.concat(chunks))
    })
    req.on('error', (error) => {
      clearTimeout(timer)
      reject(error)
    })
  })
}

function answerRefusal(res: ServerResponse, refusal: GatewayRefusal): void {
  if (res.headersSent) {
    res.destroy()
    return
  }
  const body = JSON.stringify({
    error: { source: 'orca-key-gateway', status: refusal.status, detail: refusal.message }
  })
  res.writeHead(refusal.httpStatus, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(body),
    [API_KEY_GATEWAY_STATUS_HEADER]: refusal.status
  })
  res.end(body)
}

function answerResult(res: ServerResponse, method: string, result: ApiKeyHttpResult): void {
  if (result.status !== 'ok') {
    answerRefusal(
      res,
      new GatewayRefusal(apiKeyGatewayRefusalStatus(result.status), result.status, result.detail)
    )
    return
  }
  const { response } = result
  const bytes = Buffer.from(response.body, response.bodyEncoding === 'base64' ? 'base64' : 'utf8')
  const bodyless = method === 'HEAD' || response.status === 204 || response.status === 304
  res.writeHead(response.status, {
    ...apiKeyGatewayResponseHeaders(response.headers),
    ...(bodyless ? {} : { 'content-length': bytes.length })
  })
  res.end(bodyless ? undefined : bytes)
}

export class ApiKeyGateway {
  readonly grants: ApiKeyGrants
  private server: Server | null = null
  private port = 0
  private listening: Promise<number> | null = null
  private readonly inFlight = new Map<string, number>()

  constructor(
    private readonly loadDeps: () => Promise<ApiKeyAgentDeps | null>,
    now: () => number = Date.now
  ) {
    this.grants = new ApiKeyGrants(now)
  }

  /** `http://127.0.0.1:<port>`; listens on first use. */
  async origin(): Promise<string> {
    return `http://127.0.0.1:${await this.listen()}`
  }

  close(): void {
    this.server?.closeAllConnections()
    this.server?.close()
    this.server = null
    this.port = 0
    this.listening = null
  }

  private listen(): Promise<number> {
    if (this.listening) {
      return this.listening
    }
    const listening = new Promise<number>((resolve, reject) => {
      const server = createServer((req, res) => {
        void this.handle(req, res)
      })
      server.headersTimeout = 10_000
      server.requestTimeout = BODY_DEADLINE_MS + API_KEY_HTTP_TIMEOUT_MS + 10_000
      server.once('error', (error) => {
        if (this.listening === listening) {
          this.listening = null
        }
        reject(error)
      })
      server.listen(0, '127.0.0.1', () => {
        // close() ran while this one was still starting: it is no longer the gateway's, so it stops.
        if (this.listening !== listening) {
          server.close()
          reject(new Error('The API key gateway was closed.'))
          return
        }
        const address = server.address()
        server.unref()
        this.server = server
        this.port = address && typeof address === 'object' ? address.port : 0
        resolve(this.port)
      })
    })
    this.listening = listening
    return listening
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let token: string | null = null
    try {
      const host = /^(?:127\.0\.0\.1|localhost):(\d+)$/.exec(req.headers.host ?? '')
      if (!host || Number(host[1]) !== this.port || req.headers.origin !== undefined) {
        throw new GatewayRefusal(403, 'denied', 'Not allowed.')
      }
      const target = parseApiKeyGatewayPath(req.url ?? '')
      if (!target) {
        throw new GatewayRefusal(404, 'invalid_request', 'Not an Orca key gateway address.')
      }
      const grant = this.grants.live(target.token)
      if (!grant) {
        throw new GatewayRefusal(401, 'grant_ended', GRANT_ENDED)
      }
      const count = this.inFlight.get(grant.token) ?? 0
      if (count >= MAX_IN_FLIGHT_PER_GRANT) {
        throw new GatewayRefusal(429, 'denied', 'Too many requests at once under this grant.')
      }
      token = grant.token
      this.inFlight.set(token, count + 1)
      const body = await readCappedBody(req)
      const deps = await this.loadDeps()
      if (!deps) {
        throw new GatewayRefusal(503, 'failed', 'Orca could not reach its API keys.')
      }
      // Why again: the body can take seconds, and the program may have exited meanwhile.
      if (!this.grants.live(grant.token)) {
        throw new GatewayRefusal(401, 'grant_ended', GRANT_ENDED)
      }
      const method = (req.method ?? 'GET').toUpperCase()
      const result = await sendThroughGrant(deps, grant, {
        target,
        method,
        rawHeaders: req.rawHeaders,
        body,
        isLive: () => this.grants.live(grant.token) !== null
      })
      answerResult(res, method, result)
    } catch (error) {
      answerRefusal(
        res,
        error instanceof GatewayRefusal
          ? error
          : new GatewayRefusal(502, 'failed', 'The request failed.')
      )
    } finally {
      if (token !== null) {
        const left = (this.inFlight.get(token) ?? 1) - 1
        if (left > 0) {
          this.inFlight.set(token, left)
        } else {
          this.inFlight.delete(token)
        }
      }
    }
  }
}

let shared: ApiKeyGateway | null = null

/** The app's one gateway; its listener starts with the first grant. */
export function apiKeyGateway(): ApiKeyGateway {
  shared ??= new ApiKeyGateway(loadApiKeyAgentDeps)
  return shared
}
