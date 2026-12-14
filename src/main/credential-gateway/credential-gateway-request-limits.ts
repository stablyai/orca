import type { ClientRequest, IncomingMessage, ServerResponse } from 'node:http'
import { TLSSocket } from 'node:tls'

/** Connecting and the provider's response headers; a long non-streamed answer still fits. */
const UPSTREAM_HEADERS_DEADLINE_MS = 5 * 60_000
/** No byte either way for this long ends the call; an SSE stream sends far more often. */
const UPSTREAM_IDLE_MS = 10 * 60_000

/**
 * Bounds one outbound call: a deadline until response headers, an idle limit while it streams, and
 * the call ends as soon as the agent's side closes before the answer finished.
 */
export function boundUpstream(upstream: ClientRequest, res: ServerResponse): void {
  const headersDeadline = setTimeout(
    () => upstream.destroy(new Error('upstream response headers timed out')),
    UPSTREAM_HEADERS_DEADLINE_MS
  )
  headersDeadline.unref()
  upstream.once('response', () => clearTimeout(headersDeadline))
  upstream.once('close', () => clearTimeout(headersDeadline))
  upstream.setTimeout(UPSTREAM_IDLE_MS, () => upstream.destroy(new Error('upstream went idle')))
  res.once('close', () => {
    if (!res.writableFinished) {
      upstream.destroy()
    }
  })
}

/** A stream that broke off says so by its code only; provider text never reaches the log. */
export function logStreamEnd(
  log: ((line: string) => void) | undefined,
  where: string
): (error: NodeJS.ErrnoException | null | undefined) => void {
  return (error) => {
    if (error) {
      log?.(`${where} -> stream ended early (${error.code ?? 'aborted'})`)
    }
  }
}

/** Requests one host's client certificate may have open at once; each model call buffers its body. */
const MAX_OPEN_REQUESTS_PER_HOST = 64

/** Admits a request while its host has fewer than the cap open; the count drops as each one closes. */
export function perHostRequestCap(): (req: IncomingMessage, res: ServerResponse) => boolean {
  const open = new Map<string, number>()
  return (req, res) => {
    // rejectUnauthorized: every request comes over a verified client certificate.
    const host =
      req.socket instanceof TLSSocket ? (req.socket.getPeerCertificate().fingerprint256 ?? '') : ''
    const count = open.get(host) ?? 0
    if (count >= MAX_OPEN_REQUESTS_PER_HOST) {
      return false
    }
    open.set(host, count + 1)
    res.once('close', () => {
      const left = (open.get(host) ?? 1) - 1
      if (left > 0) {
        open.set(host, left)
      } else {
        open.delete(host)
      }
    })
    return true
  }
}
