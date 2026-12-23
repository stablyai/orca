import type { LookupFunction } from 'node:net'

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])

export type LinkPreviewResource = {
  /** The URL that answered, after redirects. */
  url: URL
  mimeType: string
  contentType: string
  body: Buffer
}

export type LinkPreviewResourceRequest = {
  /** A page keeps what it read up to the cap or `</head>`; an image over the cap is dropped. */
  kind: 'page' | 'image'
  mimeTypes: ReadonlySet<string>
  maxBytes: number
  signal: AbortSignal
  lookup?: LookupFunction
  /** Refuse every cleartext hop, redirects included. */
  httpsOnly?: boolean
}

export type Hop =
  | { kind: 'redirect'; location: string }
  | { kind: 'resource'; resource: LinkPreviewResource }

export type ResponseHead = {
  status: number
  contentType: string
  contentLength: string | undefined
  location: string | undefined
}

export type BodyReader = {
  add(chunk: Buffer): Hop | null | undefined
  end(): Hop
}

export const isBodyReader = (outcome: Hop | null | BodyReader): outcome is BodyReader =>
  outcome !== null && 'add' in outcome

export function readHead(
  url: URL,
  head: ResponseHead,
  request: LinkPreviewResourceRequest
): Hop | null | BodyReader {
  const { status, location } = head
  if (REDIRECT_STATUSES.has(status) || status < 200 || status >= 300) {
    return REDIRECT_STATUSES.has(status) && location ? { kind: 'redirect', location } : null
  }
  const mimeType = head.contentType.split(';')[0].trim().toLowerCase()
  if (
    !request.mimeTypes.has(mimeType) ||
    (request.kind === 'image' && Number(head.contentLength) > request.maxBytes)
  ) {
    return null
  }
  return bodyReader(url, mimeType, head.contentType, request)
}

function bodyReader(
  url: URL,
  mimeType: string,
  contentType: string,
  request: LinkPreviewResourceRequest
): BodyReader {
  const chunks: Buffer[] = []
  let size = 0
  let headTail = ''
  const end = (): Hop => ({
    kind: 'resource',
    resource: { url, mimeType, contentType, body: Buffer.concat(chunks) }
  })
  return {
    end,
    add(chunk) {
      size += chunk.length
      if (size > request.maxBytes) {
        if (request.kind === 'image') {
          return null
        }
        chunks.push(chunk.subarray(0, chunk.length - (size - request.maxBytes)))
        return end()
      }
      chunks.push(chunk)
      if (request.kind === 'page') {
        // Only the new chunk plus a short carry is searched, so the scan stays linear.
        const window = headTail + chunk.toString('latin1')
        if (/<\/head\s*>/i.test(window)) {
          return end()
        }
        headTail = window.slice(-8)
      }
      return undefined
    }
  }
}
