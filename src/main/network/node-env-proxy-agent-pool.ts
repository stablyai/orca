import {
  Agent as HttpAgent,
  request as httpRequest,
  type ClientRequest,
  type OutgoingHttpHeaders
} from 'node:http'
import {
  Agent as HttpsAgent,
  request as httpsRequest,
  type RequestOptions as HttpsRequestOptions
} from 'node:https'
import { isIP } from 'node:net'
import type { Duplex } from 'node:stream'
import {
  buildProxyAuthorizationHeader,
  invokeConnectError,
  openHttpConnectTunnel,
  parseExplicitPort,
  unbracketHost,
  type ConnectRequestOptions
} from '../../shared/network/websocket/http-connect-tunnel'

const DEFAULT_USER_AGENT = 'node'
const MAX_POOLED_AGENTS = 16
// Keep warm connections across LLM thinking pauses while closing idle sockets before common 60s+ proxy cutoffs.
const IDLE_SOCKET_TIMEOUT_MS = 30_000
const MAX_FREE_SOCKETS_PER_KEY = 16

type PooledConnectOptions = ConnectRequestOptions & {
  connectSignal?: AbortSignal
}

type ProxiedHttpsRequestOptions = HttpsRequestOptions & {
  connectSignal?: AbortSignal
}

const caPoolIds = new WeakMap<object, number>()
let nextCaPoolId = 1

// Avoid https.Agent.getName() serializing hundreds of PEM roots into a ~1.2 MB key on every request.
function getHttpsAgentNameWithCompactCa(
  baseName: (options: HttpsRequestOptions) => string,
  options: HttpsRequestOptions
): string {
  const ca = options.ca
  if (!ca || typeof ca !== 'object') {
    return baseName(options)
  }
  let id = caPoolIds.get(ca)
  if (id === undefined) {
    id = nextCaPoolId
    nextCaPoolId += 1
    caPoolIds.set(ca, id)
  }
  return `${baseName({ ...options, ca: undefined })}:ca#${id}`
}

class CompactCaHttpsAgent extends HttpsAgent {
  override getName(options: HttpsRequestOptions = {}): string {
    return getHttpsAgentNameWithCompactCa((opts) => super.getName(opts), options)
  }
}

/** Keep-alive HTTPS CONNECT proxy agent; Node's https.Agent keys free sockets by target host, port, and TLS options. */
class PooledHttpsConnectProxyAgent extends CompactCaHttpsAgent {
  private readonly proxyUrl: URL
  private readonly pendingAborts = new Set<() => void>()
  private destroyed = false

  constructor(proxyUrl: URL) {
    super({
      keepAlive: true,
      timeout: IDLE_SOCKET_TIMEOUT_MS,
      maxSockets: Infinity,
      maxFreeSockets: MAX_FREE_SOCKETS_PER_KEY
    })
    this.proxyUrl = new URL(proxyUrl.href)
  }

  hasPendingConnects(): boolean {
    return this.pendingAborts.size > 0
  }

  override destroy(): void {
    this.destroyed = true
    const aborts = [...this.pendingAborts]
    this.pendingAborts.clear()
    for (const abort of aborts) {
      abort()
    }
    super.destroy()
  }

  override createConnection(
    options: PooledConnectOptions,
    callback?: (err: Error | null, stream: Duplex) => void
  ): Duplex | null | undefined {
    if (!callback) {
      return undefined
    }
    // Strip per-request signal before Agent.installListeners retains options for the socket's lifetime.
    const connectSignal = options.connectSignal
    delete options.connectSignal
    if (this.destroyed) {
      invokeConnectError(callback, new Error('Proxy CONNECT aborted'))
      return undefined
    }
    const targetHost = unbracketHost(options.host ?? '')
    const targetPort = parseExplicitPort(options.port, 443)
    let done = false
    let cancel: () => void = () => undefined
    cancel = openHttpConnectTunnel(
      {
        proxyUrl: this.proxyUrl,
        isSecure: true,
        targetHost,
        targetPort,
        options,
        proxyCa: options.ca,
        signal: connectSignal
      },
      (err, stream) => {
        done = true
        this.pendingAborts.delete(cancel)
        callback(err, stream)
      }
    )
    if (!done) {
      this.pendingAborts.add(cancel)
    }
    return undefined
  }
}

const pooledAgents = new Map<string, HttpAgent>()

function proxyPoolKey(kind: 'https-tunnel' | 'http-forward', proxyUrl: URL): string {
  const proxyPort = parseExplicitPort(proxyUrl.port, proxyUrl.protocol === 'https:' ? 443 : 80)
  return [
    kind,
    proxyUrl.protocol,
    unbracketHost(proxyUrl.hostname),
    String(proxyPort),
    proxyUrl.username,
    proxyUrl.password
  ].join('\0')
}

function hasInFlightWork(agent: HttpAgent): boolean {
  if (Object.values(agent.sockets).some((list) => (list?.length ?? 0) > 0)) {
    return true
  }
  if (Object.values(agent.requests).some((list) => (list?.length ?? 0) > 0)) {
    return true
  }
  return agent instanceof PooledHttpsConnectProxyAgent && agent.hasPendingConnects()
}

function destroyFreeSockets(agent: HttpAgent): void {
  for (const sockets of Object.values(agent.freeSockets)) {
    sockets?.forEach((socket) => socket.destroy())
  }
}

function retireAgent(agent: HttpAgent): void {
  // Prevent in-flight sockets from returning to the idle pool without killing active requests.
  agent.maxFreeSockets = 0
  destroyFreeSockets(agent)
  if (!hasInFlightWork(agent)) {
    agent.destroy()
  }
}

function getOrCreateAgent(key: string, create: () => HttpAgent): HttpAgent {
  const existing = pooledAgents.get(key)
  if (existing) {
    pooledAgents.delete(key)
    pooledAgents.set(key, existing)
    return existing
  }
  const agent = create()
  pooledAgents.set(key, agent)
  if (pooledAgents.size > MAX_POOLED_AGENTS) {
    const oldestKey = pooledAgents.keys().next().value
    if (oldestKey !== undefined) {
      const oldest = pooledAgents.get(oldestKey)
      pooledAgents.delete(oldestKey)
      if (oldest) {
        retireAgent(oldest)
      }
    }
  }
  return agent
}

function getPooledHttpsProxyAgent(proxyUrl: URL): HttpAgent {
  return getOrCreateAgent(
    proxyPoolKey('https-tunnel', proxyUrl),
    () => new PooledHttpsConnectProxyAgent(proxyUrl)
  )
}

function getPooledHttpProxyAgent(proxyUrl: URL): HttpAgent {
  const agentOptions = {
    keepAlive: true,
    timeout: IDLE_SOCKET_TIMEOUT_MS,
    maxSockets: Infinity,
    maxFreeSockets: MAX_FREE_SOCKETS_PER_KEY
  }
  return getOrCreateAgent(proxyPoolKey('http-forward', proxyUrl), () =>
    proxyUrl.protocol === 'https:'
      ? new CompactCaHttpsAgent(agentOptions)
      : new HttpAgent(agentOptions)
  )
}

let directHttpAgent: HttpAgent | null = null
let directHttpsAgent: CompactCaHttpsAgent | null = null

function directAgentOptions() {
  return {
    keepAlive: true,
    timeout: IDLE_SOCKET_TIMEOUT_MS,
    maxSockets: Infinity,
    maxFreeSockets: MAX_FREE_SOCKETS_PER_KEY
  }
}

export function dropIdleDirectSockets(targetUrl: URL): void {
  const agent = targetUrl.protocol === 'https:' ? directHttpsAgent : directHttpAgent
  if (agent) {
    destroyFreeSockets(agent)
  }
}

export function openDirectRequest(
  targetUrl: URL,
  method: string,
  headers: Headers,
  ca?: readonly string[]
): ClientRequest {
  const outgoingHeaders: OutgoingHttpHeaders = Object.fromEntries(headers)
  outgoingHeaders['accept-encoding'] ??= 'identity'
  outgoingHeaders['user-agent'] ??= DEFAULT_USER_AGENT
  delete outgoingHeaders['proxy-authorization']
  if (targetUrl.protocol === 'https:') {
    const port = targetUrl.port ? Number(targetUrl.port) : 443
    directHttpsAgent ??= new CompactCaHttpsAgent(directAgentOptions())
    return httpsRequest(targetUrl, {
      agent: directHttpsAgent,
      port,
      method,
      headers: outgoingHeaders,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Node https.request only reads `ca`; preserving reference identity keeps WeakMap pool IDs stable.
      ...(ca ? { ca: ca as string[] } : {})
    })
  }
  directHttpAgent ??= new HttpAgent(directAgentOptions())
  return httpRequest(targetUrl, {
    agent: directHttpAgent,
    method,
    headers: outgoingHeaders
  })
}

export function dropIdleProxySockets(proxyUrl: URL, targetUrl: URL): void {
  const kind = targetUrl.protocol === 'https:' ? 'https-tunnel' : 'http-forward'
  const agent = pooledAgents.get(proxyPoolKey(kind, proxyUrl))
  if (agent) {
    destroyFreeSockets(agent)
  }
}

export function openProxiedRequest(
  proxyUrl: URL,
  targetUrl: URL,
  method: string,
  headers: Headers,
  connectSignal: AbortSignal,
  ca?: readonly string[]
): ClientRequest {
  const outgoingHeaders: OutgoingHttpHeaders = Object.fromEntries(headers)
  outgoingHeaders['accept-encoding'] ??= 'identity'
  outgoingHeaders['user-agent'] ??= DEFAULT_USER_AGENT
  if (targetUrl.protocol === 'https:') {
    // Proxy credentials belong only on the CONNECT handshake, never inside the tunneled request.
    delete outgoingHeaders['proxy-authorization']
    const port = targetUrl.port ? Number(targetUrl.port) : 443
    const opts: ProxiedHttpsRequestOptions = {
      agent: getPooledHttpsProxyAgent(proxyUrl),
      port,
      method,
      headers: outgoingHeaders,
      connectSignal,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Node https.request only reads `ca`; preserving reference identity keeps WeakMap pool IDs stable.
      ...(ca ? { ca: ca as string[] } : {})
    }
    return httpsRequest(targetUrl, opts)
  }
  const proxyHost = unbracketHost(proxyUrl.hostname)
  const proxyPort = parseExplicitPort(proxyUrl.port, proxyUrl.protocol === 'https:' ? 443 : 80)
  const absoluteTarget = new URL(targetUrl.href)
  absoluteTarget.hash = ''
  outgoingHeaders.host ??= targetUrl.host
  const proxyAuth = buildProxyAuthorizationHeader(proxyUrl)
  if (proxyAuth) {
    outgoingHeaders['proxy-authorization'] = proxyAuth
  } else {
    delete outgoingHeaders['proxy-authorization']
  }
  // Dedicated non-proxyEnv agents prevent recursive proxying under NODE_USE_ENV_PROXY=1 while keeping connections warm.
  const opts = {
    host: proxyHost,
    port: proxyPort,
    method,
    path: absoluteTarget.href,
    headers: outgoingHeaders,
    agent: getPooledHttpProxyAgent(proxyUrl)
  }
  return proxyUrl.protocol === 'https:'
    ? httpsRequest({
        ...opts,
        servername: isIP(proxyHost) ? '' : proxyHost,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Node https.request only reads `ca`; preserving reference identity keeps WeakMap pool IDs stable.
        ...(ca ? { ca: ca as string[] } : {})
      })
    : httpRequest(opts)
}
