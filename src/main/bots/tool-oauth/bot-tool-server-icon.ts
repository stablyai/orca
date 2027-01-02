// Captures a safe inline icon from an MCP server's `initialize` `serverInfo.icons` once after
// OAuth sign-in, so renderers and mobile clients never contact untrusted remote icon hosts.
import { MAX_BOT_TOOL_SERVER_ICON_LENGTH } from '#shared/bot-tools'
import {
  detectBrowserImageMimeType,
  detectImageFileSignature
} from '#shared/file-content/image-file-signature'
import { readSvgIntrinsicSize } from '#shared/file-preview/svg-document'
import { readFetchResponseBytesWithinLimit } from '#shared/network/fetch-response-body'
import { htmlStartTagEnd } from '#shared/text/html-start-tag-end'
import { commitBotToolOAuthAsync } from '../tools/bot-tool-credentials-async'
import { fetchFor, inTransaction, type BotToolOAuthKey } from './bot-tool-oauth'
import { fetchMcpInitializeIcons, type McpServerIconCandidate } from './bot-tool-oauth-discovery'
import { isSecureOAuthEndpoint, type OAuthFetch } from './secure-oauth-fetch'

export const MAX_SERVER_ICON_BYTES = 64 * 1024
const ICON_CAPTURE_DEADLINE_MS = 10_000
const MAX_ICON_CANDIDATES = 8
const TARGET_ICON_PX = 32
const DATA_URI_PATTERN = /^data:([^;,]+)((?:;[^;,]+)*),([\s\S]*)$/i
const RASTER_MIME_TYPES = new Set(['image/png', 'image/webp', 'image/jpeg', 'image/gif'])

const FORBIDDEN_SVG_TAGS = new Set([
  'script',
  'foreignobject',
  'iframe',
  'object',
  'embed',
  'audio',
  'video',
  'link',
  'meta',
  'applet',
  'base'
])
const START_TAG_ATTRIBUTE_PATTERN = /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>/]+)))?/g

function isInternalFragment(raw: string): boolean {
  const trimmed = raw.trim()
  const unquoted =
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
      ? trimmed.slice(1, -1).trim()
      : trimmed
  return unquoted.length > 1 && unquoted.startsWith('#')
}

function hasExternalUrlReference(text: string): boolean {
  for (const match of text.matchAll(/\burl\s*\(([^)]*)/gi)) {
    if (!isInternalFragment(match[1] ?? '')) {
      return true
    }
  }
  return false
}

function hasUnsafeCss(css: string): boolean {
  return (
    /\\[\da-z]/i.test(css) ||
    /@import\b/i.test(css) ||
    /\bexpression\s*\(/i.test(css) ||
    /\b(?:javascript|vbscript)\s*:/i.test(css) ||
    hasExternalUrlReference(css)
  )
}

function localXmlName(name: string): string {
  const colon = name.lastIndexOf(':')
  return (colon === -1 ? name : name.slice(colon + 1)).toLowerCase()
}

function areTagAttributesSafe(source: string): boolean {
  for (const match of source.matchAll(START_TAG_ATTRIBUTE_PATTERN)) {
    const rawName = match[1]!
    const lowerName = rawName.toLowerCase()
    const localName = localXmlName(rawName)
    const value = match[2] ?? match[3] ?? match[4] ?? ''
    if (/^on[a-z]+$/.test(lowerName)) {
      return false
    }
    if ((localName === 'href' || localName === 'src') && !isInternalFragment(value)) {
      return false
    }
    if (localName === 'style' && hasUnsafeCss(value)) {
      return false
    }
    if (/\b(?:javascript|vbscript)\s*:/i.test(value) || hasExternalUrlReference(value)) {
      return false
    }
  }
  return true
}

/**
 * Scans a `<style>` element's body linearly to its real closing tag, skipping CDATA and comments
 * so a `</style` inside CDATA cannot hide later escaped CSS. Returns the index after `</style...>`,
 * or -1 if unsafe or unterminated.
 */
function scanSafeStyleElement(markup: string, lower: string, from: number): number {
  let cursor = from
  while (cursor < markup.length) {
    const lt = markup.indexOf('<', cursor)
    if (lt === -1) {
      return hasUnsafeCss(markup.slice(cursor)) ? -1 : markup.length
    }
    if (lt > cursor && hasUnsafeCss(markup.slice(cursor, lt))) {
      return -1
    }
    if (lower.startsWith('<![cdata[', lt)) {
      const cdataEnd = markup.indexOf(']]>', lt + 9)
      if (cdataEnd === -1 || hasUnsafeCss(markup.slice(lt + 9, cdataEnd))) {
        return -1
      }
      cursor = cdataEnd + 3
      continue
    }
    if (markup.startsWith('<!--', lt)) {
      const commentEnd = markup.indexOf('-->', lt + 4)
      if (commentEnd === -1) {
        return -1
      }
      cursor = commentEnd + 3
      continue
    }
    if (markup.startsWith('</', lt)) {
      const closeEnd = markup.indexOf('>', lt + 2)
      if (closeEnd === -1) {
        return -1
      }
      const closeName = markup.slice(lt + 2, closeEnd).trim()
      if (localXmlName(closeName) === 'style') {
        return closeEnd + 1
      }
      cursor = closeEnd + 1
      continue
    }
    cursor = lt + 1
  }
  return -1
}

/**
 * Single-pass linear static SVG validator: rejects declarations, stylesheets, forbidden elements,
 * event handlers, escaped CSS (including inside CDATA), and external references without rescanning
 * attribute values.
 */
function isSafeStaticSvg(markup: string): boolean {
  const lower = markup.toLowerCase()
  for (let index = 0; index < markup.length;) {
    const lt = markup.indexOf('<', index)
    if (lt === -1) {
      break
    }
    if (markup.startsWith('<!--', lt)) {
      const end = markup.indexOf('-->', lt + 4)
      if (end === -1) {
        return false
      }
      index = end + 3
      continue
    }
    if (lower.startsWith('<![cdata[', lt)) {
      const end = markup.indexOf(']]>', lt + 9)
      if (end === -1) {
        return false
      }
      index = end + 3
      continue
    }
    if (markup.startsWith('<?', lt)) {
      // Allow only the standard XML declaration (`<?xml ...?>`), never `<?xml-stylesheet ...?>`.
      if (!/^<\?xml(?=[\s?])/i.test(markup.slice(lt, lt + 6))) {
        return false
      }
      const end = markup.indexOf('?>', lt + 2)
      if (end === -1) {
        return false
      }
      index = end + 2
      continue
    }
    if (markup[lt + 1] === '!') {
      // Reject DOCTYPE, ENTITY and any other SGML/XML declaration.
      return false
    }
    if (markup[lt + 1] === '/') {
      const end = markup.indexOf('>', lt + 2)
      if (end === -1) {
        return false
      }
      index = end + 1
      continue
    }
    let nameEnd = lt + 1
    while (nameEnd < markup.length && !/[\s/>]/.test(markup[nameEnd]!)) {
      nameEnd += 1
    }
    if (nameEnd === lt + 1) {
      return false
    }
    const localName = localXmlName(markup.slice(lt + 1, nameEnd))
    if (FORBIDDEN_SVG_TAGS.has(localName)) {
      return false
    }
    const tagEnd = htmlStartTagEnd(markup, nameEnd)
    if (tagEnd === -1) {
      return false
    }
    const selfClosing = markup[tagEnd - 1] === '/'
    const attrSlice = markup.slice(nameEnd, selfClosing ? tagEnd - 1 : tagEnd)
    if (!areTagAttributesSafe(attrSlice)) {
      return false
    }
    index = tagEnd + 1
    if (localName === 'style' && !selfClosing) {
      const afterStyle = scanSafeStyleElement(markup, lower, index)
      if (afterStyle === -1) {
        return false
      }
      index = afterStyle
    }
  }
  return true
}

/** Validates raw image bytes by content signature (never trusting headers) and encodes an inline data URI. */
export function encodeSafeServerIcon(bytes: Uint8Array): string | null {
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_SERVER_ICON_BYTES) {
    return null
  }
  const raster = detectImageFileSignature(bytes)
  if (raster) {
    const uri = `data:${raster.mimeType};base64,${Buffer.from(bytes).toString('base64')}`
    return uri.length <= MAX_BOT_TOOL_SERVER_ICON_LENGTH ? uri : null
  }
  if (detectBrowserImageMimeType(bytes) !== 'image/svg+xml') {
    return null
  }
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch {
    return null
  }
  if (text.includes('\0') || readSvgIntrinsicSize(text) === null || !isSafeStaticSvg(text)) {
    return null
  }
  const uri = `data:image/svg+xml;base64,${Buffer.from(text, 'utf8').toString('base64')}`
  return uri.length <= MAX_BOT_TOOL_SERVER_ICON_LENGTH ? uri : null
}

function decodeInlineIconDataUri(src: string): Uint8Array | null {
  if (src.length > MAX_BOT_TOOL_SERVER_ICON_LENGTH) {
    return null
  }
  const match = DATA_URI_PATTERN.exec(src)
  if (!match) {
    return null
  }
  const mime = match[1]!.trim().toLowerCase()
  const params = match[2]!.toLowerCase().split(';').filter(Boolean)
  const payload = match[3]!
  if (!RASTER_MIME_TYPES.has(mime) && mime !== 'image/svg+xml') {
    return null
  }
  if (params.includes('base64')) {
    const compact = payload.replace(/\s+/g, '')
    if (!compact || compact.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(compact)) {
      return null
    }
    const bytes = Buffer.from(compact, 'base64')
    return bytes.byteLength <= MAX_SERVER_ICON_BYTES ? bytes : null
  }
  if (mime !== 'image/svg+xml') {
    return null
  }
  try {
    const bytes = Buffer.from(decodeURIComponent(payload), 'utf8')
    return bytes.byteLength <= MAX_SERVER_ICON_BYTES ? bytes : null
  } catch {
    return null
  }
}

function formatPriority(candidate: McpServerIconCandidate): number {
  const mime = candidate.mimeType?.split(';', 1)[0]?.trim().toLowerCase()
  if (mime && RASTER_MIME_TYPES.has(mime)) {
    return 0
  }
  if (mime === 'image/svg+xml') {
    return 2
  }
  const lower = candidate.src.toLowerCase()
  if (
    lower.startsWith('data:image/png;') ||
    lower.startsWith('data:image/webp;') ||
    lower.startsWith('data:image/jpeg;') ||
    lower.startsWith('data:image/gif;') ||
    /\.(?:png|webp|jpe?g|gif)(?:[?#]|$)/.test(lower)
  ) {
    return 0
  }
  if (lower.startsWith('data:image/svg+xml') || /\.svg(?:[?#]|$)/.test(lower)) {
    return 2
  }
  return 1
}

function themePriority(candidate: McpServerIconCandidate): number {
  return candidate.theme === undefined ? 0 : candidate.theme === 'light' ? 1 : 2
}

function sizeScore(candidate: McpServerIconCandidate): number {
  let best = Number.POSITIVE_INFINITY
  for (const raw of candidate.sizes ?? []) {
    if (raw.toLowerCase() === 'any') {
      best = Math.min(best, TARGET_ICON_PX)
      continue
    }
    const match = /^(\d+)x(\d+)$/i.exec(raw.trim())
    if (!match) {
      continue
    }
    const side = Math.min(Number(match[1]), Number(match[2]))
    if (side >= TARGET_ICON_PX) {
      best = Math.min(best, side)
    }
  }
  return best
}

function rankIconCandidates(
  candidates: readonly McpServerIconCandidate[]
): McpServerIconCandidate[] {
  return candidates
    .filter((candidate) => typeof candidate.src === 'string' && candidate.src.trim().length > 0)
    .slice(0, MAX_ICON_CANDIDATES)
    .sort(
      (left, right) =>
        formatPriority(left) - formatPriority(right) ||
        themePriority(left) - themePriority(right) ||
        sizeScore(left) - sizeScore(right)
    )
}

async function fetchSafeRemoteIcon(
  src: string,
  fetchFn: OAuthFetch,
  signal: AbortSignal
): Promise<string | null> {
  let parsed: URL
  try {
    parsed = new URL(src)
  } catch {
    return null
  }
  if (parsed.username || parsed.password || !isSecureOAuthEndpoint(parsed)) {
    return null
  }
  let response: Response
  try {
    response = await fetchFn(parsed.href, {
      method: 'GET',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      signal,
      headers: {
        accept: 'image/png, image/webp, image/jpeg, image/gif, image/svg+xml'
      }
    })
  } catch {
    return null
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined)
    return null
  }
  let bytes: Uint8Array
  try {
    bytes = await readFetchResponseBytesWithinLimit(response, MAX_SERVER_ICON_BYTES)
  } catch {
    return null
  }
  return encodeSafeServerIcon(bytes)
}

/** Selects and validates the first safe icon from MCP `serverInfo.icons`, preferring raster formats. */
export async function resolveBotToolServerIcon(
  candidates: readonly McpServerIconCandidate[],
  options: { fetch: OAuthFetch; signal: AbortSignal }
): Promise<string | null> {
  for (const candidate of rankIconCandidates(candidates)) {
    if (options.signal.aborted) {
      return null
    }
    const src = candidate.src.trim()
    if (src.toLowerCase().startsWith('data:')) {
      const bytes = decodeInlineIconDataUri(src)
      const encoded = bytes ? encodeSafeServerIcon(bytes) : null
      if (encoded) {
        return encoded
      }
      continue
    }
    const encoded = await fetchSafeRemoteIcon(src, options.fetch, options.signal)
    if (encoded) {
      return encoded
    }
  }
  return null
}

const captures = new Set<Promise<void>>()

function trackCapture(work: Promise<void>): Promise<void> {
  const tracked = work.catch(() => undefined).finally(() => captures.delete(tracked))
  captures.add(tracked)
  return tracked
}

/** Settles once every icon capture and cleanup started so far has finished; for tests and shutdown. */
export async function settleBotToolServerIcons(): Promise<void> {
  while (captures.size > 0) {
    await Promise.all(captures)
  }
}

/**
 * Fetches `serverInfo.icons` once for a newly completed sign-in grant and stores the validated
 * inline image on that OAuth record if the same grant and URL still stand.
 */
export function captureBotToolServerIcon(
  key: BotToolOAuthKey,
  url: string,
  grant: number,
  accessToken: string
): Promise<void> {
  return trackCapture(captureNow(key, url, grant, accessToken))
}

async function captureNow(
  key: BotToolOAuthKey,
  url: string,
  grant: number,
  accessToken: string
): Promise<void> {
  const deadline = AbortSignal.timeout(ICON_CAPTURE_DEADLINE_MS)
  // Streaming transport lets open SSE `initialize` responses settle as soon as the first event lands.
  const initFetch = fetchFor(url, deadline, { stream: true })
  const candidates = await fetchMcpInitializeIcons(url, accessToken, {
    fetch: initFetch,
    signal: deadline,
    onCleanup: (cleanup) => {
      void trackCapture(cleanup)
    }
  })
  if (candidates.length === 0) {
    return
  }
  // Cosmetic icon fetches require public HTTPS off the MCP server's own origin even for private MCP servers.
  const iconFetch = fetchFor(url, deadline, { strictPrivateOrigin: true })
  const serverIcon = await resolveBotToolServerIcon(candidates, {
    fetch: iconFetch,
    signal: deadline
  })
  if (!serverIcon) {
    return
  }
  await inTransaction(key, () =>
    commitBotToolOAuthAsync(
      key.folder,
      key.credentialId,
      (current) => {
        if (!current || current.url !== url || current.grant !== grant) {
          return undefined
        }
        return {
          url: current.url,
          grant: current.grant,
          record: { ...current.record, serverIcon }
        }
      },
      { statusOnly: true }
    )
  )
}
