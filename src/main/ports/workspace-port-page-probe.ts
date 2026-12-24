import http from 'node:http'
import https from 'node:https'
import type { Socket } from 'node:net'
import { readPageMetadata } from '../network/page-metadata/page-metadata-client'
import {
  LOOPBACK_LOCALHOST_HOSTS,
  connectableLoopbackHost,
  normalizeLocalhostHostname
} from '../../shared/workspace/ports/localhost-worktree-labels'
import type {
  WorkspacePortPageProbeRequest,
  WorkspacePortPageProbeResult
} from '../../shared/workspace/ports/workspace-ports'
import { verifyPortListenerIdentity } from './workspace-port-listener-verify'
import {
  deleteVerifiedListenerDigest,
  hasVerifiedListenerDigest,
  invalidateMismatchedVerifiedListenerDigest,
  listenerMetadataDigest,
  setVerifiedListenerDigest,
  verifiedListenerCacheGeneration,
  verifiedListenerCacheKey
} from './verified-listener-metadata-cache'

const PROBE_TIMEOUT_MS = 3000
const PROBE_IDLE_MS = 1500
const MAX_PAGE_BYTES = 256 * 1024
const MAX_FAVICON_BYTES = 64 * 1024
const MAX_REDIRECTS = 3
const NOT_PAGE: WorkspacePortPageProbeResult = { kind: 'not-page' }

// Reserve the end of the 15 second RPC deadline for parsing and the reply.
type ProbeConnection = { agent: http.Agent; budget: AbortSignal }

type ProbeResponse = {
  status: number
  location: string | undefined
  contentType: string
  body: Buffer
  socket: Socket | null
  timedOut: boolean
}

export async function probeWorkspacePortPage(
  request: WorkspacePortPageProbeRequest
): Promise<WorkspacePortPageProbeResult> {
  const origin = loopbackOrigin(request)
  if (!origin) {
    return NOT_PAGE
  }
  const cacheKey = verifiedListenerCacheKey(origin, request.expectedPid, request.expectedSocketId)
  const client = request.protocol === 'https' ? https : http
  const agent = new client.Agent({ keepAlive: true, maxSockets: 1, agentKeepAliveTimeoutBuffer: 0 })
  try {
    const result = await probePage(
      new URL('/', origin),
      { agent, budget: AbortSignal.timeout(12_000) },
      request,
      cacheKey
    )
    if (result.kind === 'not-page' && cacheKey !== null) {
      deleteVerifiedListenerDigest(cacheKey)
    }
    return result
  } finally {
    agent.destroy()
  }
}

async function probePage(
  initialUrl: URL,
  connection: ProbeConnection,
  request: WorkspacePortPageProbeRequest,
  cacheKey: string | null
): Promise<WorkspacePortPageProbeResult> {
  let url = initialUrl
  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
    // A redirect may close the previously reusable socket as the next GET starts.
    const read = () => fetchLoopback(url, MAX_PAGE_BYTES, connection)
    const response = (await read()) ?? (redirects ? await read() : null)
    if (!response || response === 'timeout') {
      return NOT_PAGE
    }
    if (response.status >= 300 && response.status < 400 && response.location) {
      let next: URL
      try {
        next = new URL(response.location, url)
      } catch {
        return NOT_PAGE
      }
      // Redirects cannot turn a listener probe into a request to another origin.
      if (next.origin !== url.origin) {
        return NOT_PAGE
      }
      url = next
      continue
    }
    if (response.status < 200 || response.status >= 300) {
      return NOT_PAGE
    }
    if (!response.contentType.toLowerCase().includes('text/html')) {
      return NOT_PAGE
    }
    const metadata = await readPageMetadata(response.body)
    const favicon = await fetchFaviconDataUrl(
      metadata?.iconHref ?? '/favicon.ico',
      url,
      connection,
      response,
      metadata?.title
    )
    const title = metadata?.title ?? null
    const needsVerifyListener = Boolean(
      favicon.faviconDataUrl &&
      !metadata?.iconHref?.startsWith('data:') &&
      (!response.socket || response.socket.destroyed)
    )
    let verifyListener = false
    if (needsVerifyListener) {
      const cached =
        cacheKey !== null
          ? { key: cacheKey, digest: listenerMetadataDigest(title, favicon.faviconDataUrl) }
          : null
      if (!cached || !hasVerifiedListenerDigest(cached.key, cached.digest)) {
        const generation = cached ? verifiedListenerCacheGeneration() : 0
        const verified = await verifyPortListenerIdentity({
          port: request.port,
          pid: request.expectedPid,
          socketId: request.expectedSocketId,
          signal: connection.budget
        })
        if (cached) {
          if (verified) {
            setVerifiedListenerDigest(cached.key, cached.digest, generation)
          } else {
            deleteVerifiedListenerDigest(cached.key)
          }
        }
        verifyListener = !verified
      }
    } else if (cacheKey !== null) {
      invalidateMismatchedVerifiedListenerDigest(cacheKey, title, favicon.faviconDataUrl)
    }
    return {
      kind: 'page',
      title,
      ...favicon,
      ...(verifyListener ? { verifyListener: true as const } : {}),
      ...(!metadata || response.timedOut ? { metadataUnavailable: true as const } : {})
    }
  }
  return NOT_PAGE
}

function loopbackOrigin({ host, port, protocol }: WorkspacePortPageProbeRequest): string | null {
  const bare = normalizeLocalhostHostname(host)
  if (!LOOPBACK_LOCALHOST_HOSTS.has(bare) || !Number.isInteger(port) || port < 1 || port > 65535) {
    return null
  }
  const connectHost = connectableLoopbackHost(bare)
  const urlHost = connectHost.includes(':') ? `[${connectHost}]` : connectHost
  return `${protocol === 'https' ? 'https' : 'http'}://${urlHost}:${port}`
}

function fetchLoopback(
  url: URL,
  maxBytes: number,
  { agent, budget }: ProbeConnection,
  pageSocket?: Socket | null
): Promise<ProbeResponse | null | 'timeout'> {
  if (budget.aborted || pageSocket?.destroyed) {
    return Promise.resolve(null)
  }
  return new Promise((resolve) => {
    const idle = new AbortController()
    const signal = AbortSignal.any([budget, idle.signal, AbortSignal.timeout(PROBE_TIMEOUT_MS)])
    const client = url.protocol === 'https:' ? https : http
    let finishPage: (() => void) | undefined
    const fail = (): void =>
      signal.aborted && finishPage ? finishPage() : resolve(signal.aborted ? 'timeout' : null)
    const request = client.get(
      url,
      {
        agent,
        headers: { accept: 'text/html,image/*;q=0.9,*/*;q=0.8' },
        // Loopback development TLS may be self-signed; return only title/icon metadata.
        rejectUnauthorized: false,
        signal
      },
      (response) => {
        const reusable =
          request.shouldKeepAlive &&
          !/^timeout=0+(?!\d)/i.test(String(response.headers['keep-alive'] ?? ''))
        const socket = reusable ? response.socket : null
        const chunks: Buffer[] = []
        let size = 0
        const finish = (): void => {
          finishPage = undefined
          resolve({
            status: response.statusCode ?? 0,
            location: response.headers.location,
            contentType: response.headers['content-type'] ?? '',
            body: Buffer.concat(chunks, Math.min(size, maxBytes)),
            socket: size < maxBytes && !signal.aborted ? socket : null,
            timedOut: signal.aborted
          })
        }
        // A streamed page can have a complete head at the deadline. Never keep a partial icon.
        if (pageSocket === undefined) {
          finishPage = finish
        }
        response.on('data', (chunk: Buffer) => {
          size += chunk.length
          chunks.push(chunk)
          if (size >= maxBytes) {
            response.destroy()
            finish()
          }
        })
        response.on('end', finish)
        response.on('error', fail)
      }
    )
    // A dev server can restart on the same port while the worker parses its page.
    request.on('socket', (socket) => {
      if (pageSocket && socket !== pageSocket) {
        resolve(null)
        request.destroy()
      }
    })
    request.setTimeout(PROBE_IDLE_MS, () => idle.abort())
    request.on('error', fail)
  })
}

type Favicon = { faviconDataUrl: string | null; metadataUnavailable?: true }
const NO_ICON: Favicon = { faviconDataUrl: null }
const RETRY_ICON: Favicon = { faviconDataUrl: null, metadataUnavailable: true }

async function fetchFaviconDataUrl(
  href: string,
  pageUrl: URL,
  connection: ProbeConnection,
  page: ProbeResponse,
  title: string | null | undefined
): Promise<Favicon> {
  if (href.startsWith('data:image/')) {
    return { faviconDataUrl: href.length <= MAX_FAVICON_BYTES * 2 ? href : null }
  }
  let iconUrl: URL
  try {
    iconUrl = new URL(href, pageUrl)
  } catch {
    return NO_ICON
  }
  if (iconUrl.origin !== pageUrl.origin) {
    return NO_ICON
  }
  const fetchIcon = (socket: Socket | null) =>
    fetchLoopback(iconUrl, MAX_FAVICON_BYTES + 1, connection, socket)
  let unverified = false
  let response = await fetchIcon(page.socket)
  if (!response && page.socket) {
    if (!page.socket.destroyed) {
      return RETRY_ICON
    }
    // A short-lived server may close during parsing or as we send the icon request.
    const current = await fetchLoopback(pageUrl, MAX_PAGE_BYTES, connection)
    if (
      current === 'timeout' ||
      !current?.socket ||
      current.status !== page.status ||
      current.contentType !== page.contentType
    ) {
      return RETRY_ICON
    }
    if (!current.body.equals(page.body)) {
      const updated = await readPageMetadata(current.body)
      if (!updated || updated.title !== title || updated.iconHref !== href) {
        return RETRY_ICON
      }
    }
    response = await fetchIcon(current.socket)
    // Two immediate closes despite keep-alive have the same effect as an explicit close.
    if (!response && current.socket.destroyed) {
      unverified = true
      response = await fetchIcon(null)
    }
  }
  if (response === 'timeout' || (!response && page.socket)) {
    return RETRY_ICON
  }
  if (
    !response ||
    response.status !== 200 ||
    response.body.length === 0 ||
    response.body.length > MAX_FAVICON_BYTES
  ) {
    return unverified ? RETRY_ICON : NO_ICON
  }
  const contentType = response.contentType.split(';')[0].trim().toLowerCase()
  // SPA fallback HTML must not become an icon based only on its URL extension.
  const untyped = contentType === '' || contentType === 'application/octet-stream'
  const imageType = contentType.startsWith('image/')
    ? contentType
    : untyped && iconUrl.pathname.toLowerCase().endsWith('.ico')
      ? 'image/x-icon'
      : null
  const faviconDataUrl = imageType
    ? `data:${imageType};base64,${response.body.toString('base64')}`
    : null
  return unverified ? { faviconDataUrl, metadataUnavailable: true } : { faviconDataUrl }
}
