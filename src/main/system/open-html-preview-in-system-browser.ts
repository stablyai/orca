import { app, shell } from 'electron'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { ensureInertHtmlDocument } from '#shared/markdown/inert-html-frame-head'

export const MAX_HTML_PREVIEW_BYTES = 2 * 1024 * 1024
const MAX_KEPT_PREVIEWS = 16
const DEFAULT_PREVIEW_TTL_MS = 5 * 60 * 1000
const PREVIEW_PATH_RE = /^\/([0-9a-f]{32})\/preview\.html$/
const PREVIEW_HTTP_CSP =
  "default-src 'none'; img-src data:; style-src 'unsafe-inline'; form-action 'none'; frame-ancestors 'none'"

type PreviewEntry = {
  html: string
  tokenBytes: Buffer
  expiresAt: number
  timer: ReturnType<typeof setTimeout>
}

type ActiveServer = {
  server: Server
  port: number
}

type HtmlPreviewServerOptions = {
  ttlMs?: number
  maxEntries?: number
  openExternalUrl?: (url: string) => Promise<void>
  now?: () => number
}

function writePlainResponse(
  res: ServerResponse,
  status: number,
  body: string,
  extraHeaders?: Record<string, string>
): void {
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders
  })
  res.end(body)
}

function findMatchingEntry(
  entries: Map<string, PreviewEntry>,
  token: string
): [string, PreviewEntry] | null {
  const candidate = Buffer.from(token, 'ascii')
  let matched: [string, PreviewEntry] | null = null
  for (const [key, entry] of entries) {
    if (
      entry.tokenBytes.length === candidate.length &&
      timingSafeEqual(entry.tokenBytes, candidate)
    ) {
      matched = [key, entry]
    }
  }
  return matched
}

function listenLoopbackServer(
  onRequest: (req: IncomingMessage, res: ServerResponse) => void
): Promise<ActiveServer> {
  return new Promise((resolve, reject) => {
    const server = createServer(onRequest)
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject)
      const address = server.address()
      if (!address || typeof address === 'string') {
        server.close()
        reject(new Error('Failed to bind ephemeral loopback port'))
        return
      }
      server.unref()
      resolve({ server, port: address.port })
    })
  })
}

export function createHtmlPreviewServer(options: HtmlPreviewServerOptions = {}): {
  open: (rawHtml: unknown) => Promise<boolean>
  dispose: () => Promise<void>
  isListening: () => boolean
} {
  const ttlMs = options.ttlMs ?? DEFAULT_PREVIEW_TTL_MS
  const maxEntries = options.maxEntries ?? MAX_KEPT_PREVIEWS
  const openExternalUrl = options.openExternalUrl ?? ((url: string) => shell.openExternal(url))
  const now = options.now ?? Date.now

  const entries = new Map<string, PreviewEntry>()
  let active: ActiveServer | null = null
  let starting: Promise<ActiveServer> | null = null

  const closeServer = (force = false): Promise<void> => {
    const current = active
    active = null
    if (!current) {
      return Promise.resolve()
    }
    return new Promise((resolve) => {
      current.server.close(() => resolve())
      if (force) {
        current.server.closeAllConnections?.()
      } else {
        current.server.closeIdleConnections?.()
      }
    })
  }

  const removeEntry = (token: string): void => {
    const entry = entries.get(token)
    if (!entry) {
      return
    }
    clearTimeout(entry.timer)
    entries.delete(token)
    if (entries.size === 0) {
      void closeServer()
    }
  }

  const handleRequest = (req: IncomingMessage, res: ServerResponse): void => {
    const expectedHost = active ? `127.0.0.1:${active.port}` : null
    if (!expectedHost || req.headers.host !== expectedHost) {
      writePlainResponse(res, 404, 'Not found')
      return
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      writePlainResponse(res, 405, 'Method not allowed', { Allow: 'GET, HEAD' })
      return
    }
    const match = typeof req.url === 'string' ? PREVIEW_PATH_RE.exec(req.url) : null
    if (!match) {
      writePlainResponse(res, 404, 'Not found')
      return
    }
    const found = findMatchingEntry(entries, match[1]!)
    if (!found) {
      writePlainResponse(res, 404, 'Not found')
      return
    }
    const [token, entry] = found
    if (entry.expiresAt <= now()) {
      writePlainResponse(res, 404, 'Not found')
      removeEntry(token)
      return
    }
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Length': Buffer.byteLength(entry.html, 'utf8'),
      'Content-Security-Policy': PREVIEW_HTTP_CSP,
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Cache-Control': 'no-store'
    })
    res.end(req.method === 'HEAD' ? undefined : entry.html)
  }

  const ensureServer = async (): Promise<ActiveServer> => {
    if (active) {
      return active
    }
    if (!starting) {
      starting = listenLoopbackServer(handleRequest)
        .then((bound) => {
          active = bound
          return bound
        })
        .finally(() => {
          starting = null
        })
    }
    return starting
  }

  const dispose = async (): Promise<void> => {
    for (const entry of entries.values()) {
      clearTimeout(entry.timer)
    }
    entries.clear()
    if (starting) {
      await starting.catch(() => undefined)
    }
    await closeServer(true)
  }

  const open = async (rawHtml: unknown): Promise<boolean> => {
    if (typeof rawHtml !== 'string' || rawHtml.trim().length === 0) {
      return false
    }
    if (Buffer.byteLength(rawHtml, 'utf8') > MAX_HTML_PREVIEW_BYTES) {
      return false
    }

    const html = ensureInertHtmlDocument(rawHtml)
    let token: string | null = null
    try {
      const bound = await ensureServer()
      while (entries.size >= maxEntries) {
        const oldest = entries.keys().next().value
        if (oldest === undefined) {
          break
        }
        const evicted = entries.get(oldest)
        if (evicted) {
          clearTimeout(evicted.timer)
        }
        entries.delete(oldest)
      }
      token = randomBytes(16).toString('hex')
      const entryToken = token
      const timer = setTimeout(() => removeEntry(entryToken), ttlMs)
      timer.unref()
      entries.set(entryToken, {
        html,
        tokenBytes: Buffer.from(entryToken, 'ascii'),
        expiresAt: now() + ttlMs,
        timer
      })
      const url = `http://127.0.0.1:${bound.port}/${entryToken}/preview.html`
      await openExternalUrl(url)
      return true
    } catch {
      if (token) {
        removeEntry(token)
      } else if (entries.size === 0) {
        await closeServer()
      }
      return false
    }
  }

  return {
    open,
    dispose,
    isListening: () => active !== null && active.server.listening
  }
}

let defaultServer: ReturnType<typeof createHtmlPreviewServer> | null = null
let quitCleanupRegistered = false

function getDefaultPreviewServer(): ReturnType<typeof createHtmlPreviewServer> {
  if (!defaultServer) {
    defaultServer = createHtmlPreviewServer()
  }
  if (!quitCleanupRegistered && typeof app?.once === 'function') {
    quitCleanupRegistered = true
    app.once('before-quit', () => {
      void defaultServer?.dispose()
    })
  }
  return defaultServer
}

/** Serves an inert HTML preview over an ephemeral localhost-only URL and opens it in the system browser. */
export function openHtmlPreviewInSystemBrowser(rawHtml: unknown): Promise<boolean> {
  return getDefaultPreviewServer().open(rawHtml)
}
