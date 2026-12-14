import type { IncomingMessage, ServerResponse } from 'node:http'
import { createServer as createTlsServer, request as httpsRequest } from 'node:https'
import { Socket } from 'node:net'
import { pipeline } from 'node:stream'
import {
  CredentialGatewayUsageTap,
  usageLimitResetAt,
  type CredentialGatewayAccounting
} from './credential-gateway-accounting'
import {
  freshCredentialGatewayCredential,
  readCredentialGatewayCredential,
  refreshCredentialGatewayCredential,
  type CredentialGatewayAccountHome,
  type CredentialGatewayCredential
} from './credential-gateway-credentials'
import {
  presentedGatewayToken,
  type CredentialGatewayLaunch
} from './credential-gateway-launch-tokens'
import {
  authorizedLaunch,
  certifiedHost,
  refuse,
  type GatewayAccessDeps
} from './credential-gateway-access'
import { parseGitCall, gatewayGit } from './credential-gateway-git'
import { gatewayNpm } from './credential-gateway-npm'
import { readBody } from './credential-gateway-request-body'
import {
  downstreamHeaders,
  matchCredentialGatewayRoute,
  upstreamHeaders,
  upstreamPath,
  type CredentialGatewayAgent,
  type CredentialGatewayRoute
} from './credential-gateway-routes'

export type CredentialGatewayServerDeps = GatewayAccessDeps & {
  accounting: CredentialGatewayAccounting
  /** Where an account's login lives here; null when this coordinator has no such account. */
  accountHome: (
    agent: CredentialGatewayAgent,
    accountId: string | null
  ) => CredentialGatewayAccountHome | null
  /** A usage limit on the launch's account: the account to move it to, or undefined to pass it on. */
  onUsageLimit?: (
    launch: CredentialGatewayLaunch,
    resetsAt: number | null
  ) => Promise<string | null | undefined>
  /** The credential gateway is the only refresher of these logins (the coordinator's own agents use it too).
   *  Otherwise the coordinator's CLIs refresh them, and an expired login waits for that. */
  ownsRefresh: boolean
  /** The login expired and nothing here may refresh it: remote agents wait until something does. */
  onLoginWaiting?: (account: CredentialGatewayAccountHome) => void
  /** Mutual TLS: only hosts with a client certificate from this CA connect, and a token is honoured
   *  only from the host its certificate names (URI SAN orca-host:<environmentId>). */
  tls: { cert: Buffer; key: Buffer; clientCa: Buffer }
  /** What a host's own Orca may fetch on its client certificate alone: the repositories of the
   *  work placed on it; empty refuses. Only consulted with mutual TLS. */
  hostGitReadScope?: (environmentId: string) => Promise<readonly string[]>
  /** Where the coordinator keeps the bare copies workers' pushes are checked in. */
  gitMirrorRoot: string
  /** One line per request: method, route, status; never a header or a body. */
  log?: (line: string) => void
  /** Set from ORCA_CREDENTIAL_GATEWAY_ALLOW_SOURCES: a connection from elsewhere closes before TLS or HTTP. */
  sourceAllowed?: (remoteAddress: string) => boolean
}

type UpstreamAnswer = {
  status: number
  headers: IncomingMessage['headers']
  body: IncomingMessage
  /** Ends the provider request, e.g. when the agent went away mid-answer (it stops the billing). */
  abort: () => void
}

function sendUpstream(
  route: CredentialGatewayRoute,
  req: IncomingMessage,
  body: Buffer,
  credential: CredentialGatewayCredential
): Promise<UpstreamAnswer> {
  return new Promise((resolve, reject) => {
    const upstream = httpsRequest(
      {
        host: route.upstreamHost,
        path: upstreamPath(route, req.url ?? '/'),
        method: req.method,
        headers: {
          ...upstreamHeaders(route, req.headers, credential),
          'content-length': `${body.length}`
        }
      },
      (answer) =>
        resolve({
          status: answer.statusCode ?? 502,
          headers: answer.headers,
          body: answer,
          abort: () => upstream.destroy()
        })
    )
    upstream.on('error', reject)
    upstream.end(body)
  })
}

async function gateway(
  deps: CredentialGatewayServerDeps,
  req: IncomingMessage,
  res: ServerResponse
): Promise<void> {
  const route = matchCredentialGatewayRoute(req.method ?? 'GET', req.url ?? '')
  if (!route) {
    deps.log?.('unsupported model route -> refused')
    refuse(res, 403, 'The credential gateway does not carry this call.')
    return
  }
  const access = await authorizedLaunch(deps, req)
  if (!access || access.launch.agent !== route.agent) {
    refuse(res, 401, 'This launch has no gateway grant here.')
    return
  }
  const { token, launch } = access
  const body = await readBody(req)
  if (!body) {
    refuse(res, 413, 'The request is too large for the credential gateway.')
    return
  }
  let accountId = launch.accountId
  let refreshed = false
  let switched = false
  for (;;) {
    const home = deps.accountHome(route.agent, accountId)
    if (!home) {
      refuse(res, 503, 'The coordinator no longer has this account.')
      return
    }
    const credential = deps.ownsRefresh
      ? await freshCredentialGatewayCredential(home)
      : await readCredentialGatewayCredential(home)
    if (!deps.ownsRefresh && credential.expiresAt !== null && credential.expiresAt <= Date.now()) {
      // The coordinator's own CLI refreshes it; the agent holds and retries meanwhile.
      deps.onLoginWaiting?.(home)
      refuse(res, 503, "The coordinator's login is being renewed; try again shortly.")
      return
    }
    if (!deps.tokens.resolve(token) || !deps.launchAllowed(launch)) {
      refuse(res, 401, 'This launch has no gateway grant here.')
      return
    }
    const answer = await sendUpstream(route, req, body, credential)
    const where = `${req.method} ${route.upstreamHost}${upstreamPath(route, (req.url ?? '').split('?')[0])}`
    if (answer.status === 401 && !refreshed && deps.ownsRefresh) {
      answer.body.resume()
      refreshed = true
      await refreshCredentialGatewayCredential(home, credential.accessToken)
      deps.log?.(`${where} -> 401, refreshed`)
      continue
    }
    if (answer.status === 429 && !switched && deps.onUsageLimit) {
      const resetsAt = usageLimitResetAt(answer.headers)
      deps.accounting.record(
        { ...launch, accountId },
        {
          counts: { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 },
          limitedUntil: resetsAt
        }
      )
      const next = await deps.onUsageLimit({ ...launch, accountId }, resetsAt)
      if (next !== undefined && next !== accountId) {
        answer.body.resume()
        deps.tokens.rebind(token, next)
        accountId = next
        switched = true
        refreshed = false
        deps.log?.(`${where} -> 429, moved to another account`)
        continue
      }
    }
    // The Fleet page offers another account for a worker its own account has stopped.
    if (answer.status === 429) {
      deps.tokens.noteLimited(token, usageLimitResetAt(answer.headers))
    } else if (answer.status < 400) {
      deps.tokens.noteLimited(token, undefined)
    }
    deps.log?.(`${where} -> ${answer.status}`)
    const streaming = String(answer.headers['content-type'] ?? '').includes('event-stream')
    const tap = new CredentialGatewayUsageTap(streaming)
    res.writeHead(answer.status, downstreamHeaders(answer.headers))
    answer.body.on('data', (chunk: Buffer) => tap.push(chunk))
    // The agent went away (an interrupt): the provider request ends too, instead of streaming on.
    res.on('close', () => {
      if (!res.writableFinished) {
        answer.abort()
      }
    })
    pipeline(answer.body, res, (error) => {
      deps.accounting.record({ ...launch, accountId }, { counts: tap.finish() })
      if (error) {
        deps.log?.(`${where} -> stream ended early`)
      }
    })
    return
  }
}

/**
 * A host's own Orca fetching for the work placed on it (no launch token yet): only with mutual TLS,
 * only git fetches, and only the repositories of that work, as a launch that can push nothing.
 */
async function hostRuntimeRead(
  deps: CredentialGatewayServerDeps,
  req: IncomingMessage
): Promise<{ launch: CredentialGatewayLaunch } | null> {
  const host = await certifiedHost(deps, req)
  const path = req.url ?? ''
  if (
    !host ||
    !deps.hostGitReadScope ||
    presentedGatewayToken(req.headers) ||
    !path.startsWith('/git/') ||
    parseGitCall(req.method ?? 'GET', path)?.service !== 'git-upload-pack'
  ) {
    return null
  }
  const read = await deps.hostGitReadScope(host.environmentId)
  if (read.length === 0) {
    return null
  }
  return {
    launch: {
      agent: 'job',
      accountId: null,
      environmentId: host.environmentId,
      dispatchId: null,
      taskId: null,
      grantId: null,
      peerFingerprint: host.peerFingerprint,
      branch: null,
      git: { read, push: null, protectedBranches: [] },
      source: null,
      mayUseAccounts: [],
      issuedAt: Date.now()
    }
  }
}

/** Git and the package registry for the same launches, on the same token and host check. */
async function gatewayAny(
  deps: CredentialGatewayServerDeps,
  req: IncomingMessage,
  res: ServerResponse,
  ownUrl: string
): Promise<void> {
  const path = req.url ?? ''
  if (!path.startsWith('/git/') && !path.startsWith('/npm/')) {
    await gateway(deps, req, res)
    return
  }
  const access = (await authorizedLaunch(deps, req)) ?? (await hostRuntimeRead(deps, req))
  if (!access) {
    refuse(res, 401, 'This launch has no gateway grant here.')
    return
  }
  deps.log?.(path.startsWith('/npm/') ? 'registry request' : 'git request')
  if (path.startsWith('/npm/')) {
    gatewayNpm(req, res, ownUrl)
    return
  }
  await gatewayGit(access.launch, req, res, deps.gitMirrorRoot, (grantId) =>
    deps.tokens.hasGrant(grantId)
  )
}

export type CredentialGatewayServer = { url: string; close: () => Promise<void> }

/** Serves the credential gateway on `host:port`; SSE passes through unbuffered with no idle timeout. */
export function startCredentialGatewayServer(
  listen: { host: string; port: number },
  deps: CredentialGatewayServerDeps
): Promise<CredentialGatewayServer> {
  let ownUrl = ''
  const handle = (req: IncomingMessage, res: ServerResponse): void => {
    gatewayAny(deps, req, res, ownUrl).catch(() => {
      // The cause may carry provider text: only that the credential gateway failed is told.
      deps.log?.('request -> gateway failure')
      if (!res.headersSent) {
        refuse(res, 502, 'The credential gateway could not reach the provider.')
      } else {
        res.destroy()
      }
    })
  }
  const server = createTlsServer(
    {
      cert: deps.tls.cert,
      key: deps.tls.key,
      ca: deps.tls.clientCa,
      requestCert: true,
      rejectUnauthorized: true,
      minVersion: 'TLSv1.3'
    },
    handle
  )
  server.on('connection', (socket) => {
    const address = socket instanceof Socket ? socket.remoteAddress : undefined
    if (deps.sourceAllowed && !deps.sourceAllowed(address ?? '')) {
      deps.log?.('connection from a source outside the allowed list closed')
      socket.destroy()
    }
  })
  // No route upgrades: a client asking for a WebSocket hears it at once and falls back to HTTP.
  server.on('upgrade', (_req, socket) => {
    socket.end('HTTP/1.1 426 Upgrade Required\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
  })
  server.requestTimeout = 0
  server.keepAliveTimeout = 120_000
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(listen.port, listen.host, () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : listen.port
      ownUrl = `https://${listen.host.includes(':') ? `[${listen.host}]` : listen.host}:${port}`
      resolve({
        url: ownUrl,
        close: () => new Promise((done) => server.close(() => done()))
      })
    })
  })
}
