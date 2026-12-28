// Captures a safe inline icon from an MCP server's `initialize` `serverInfo.icons` once after
// OAuth sign-in, so renderers and mobile clients never contact untrusted remote icon hosts.
import { MAX_BOT_TOOL_SERVER_ICON_LENGTH } from '#shared/bot-tools'
import {
  detectBrowserImageMimeType,
  detectImageFileSignature
} from '#shared/file-content/image-file-signature'
import { readSvgIntrinsicSize } from '#shared/file-preview/svg-document'
import { readFetchResponseBytesWithinLimit } from '#shared/network/fetch-response-body'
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

function hasCssEscapeInStyle(markup: string): boolean {
  const lower = markup.toLowerCase()
  for (let from = 0; ;) {
    const start = lower.indexOf('<style', from)
    if (start === -1) {
      return false
    }
    const openEnd = lower.indexOf('>', start + 6)
    if (openEnd === -1) {
      return false
    }
    const close = lower.indexOf('</style', openEnd + 1)
    const body = lower.slice(openEnd + 1, close === -1 ? lower.length : close)
    if (/\\[\da-f]/.test(body)) {
      return true
    }
    if (close === -1) {
      return false
    }
    from = close + 7
  }
}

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

function hasExternalUrlReference(markup: string): boolean {
  for (const match of markup.matchAll(/\burl\s*\(([^)]*)/gi)) {
    if (!isInternalFragment(match[1] ?? '')) {
      return true
    }
  }
  return false
}

function hasExternalHrefOrSrc(markup: string): boolean {
  const attr = /\b(?:xlink:)?(?:href|src)\s*=/gi
  for (let match = attr.exec(markup); match !== null; match = attr.exec(markup)) {
    let i = match.index + match[0].length
    while (i < markup.length && /\s/.test(markup[i]!)) {
      i += 1
    }
    let value = ''
    const quote = markup[i]
    if (quote === '"' || quote === "'") {
      const end = markup.indexOf(quote, i + 1)
      if (end === -1) {
        return true
      }
      value = markup.slice(i + 1, end)
    } else {
      let end = i
      while (end < markup.length && !/[\s>/]/.test(markup[end]!)) {
        end += 1
      }
      value = markup.slice(i, end)
    }
    if (!isInternalFragment(value)) {
      return true
    }
  }
  return false
}

/** Rejects active markup, entities, inline event handlers and external references in untrusted SVG. */
function isSafeStaticSvg(markup: string): boolean {
  if (/<![ \t]*(?:DOCTYPE|ENTITY)\b/i.test(markup) || /<\?xml-stylesheet\b/i.test(markup)) {
    return false
  }
  if (
    /<(?:script|foreignObject|iframe|object|embed|audio|video|link|meta|applet|base)\b/i.test(
      markup
    )
  ) {
    return false
  }
  // Single separator before `on*=` keeps scanning linear even on large whitespace runs.
  if (/[\s/]on[a-z]+\s*=/i.test(markup)) {
    return false
  }
  if (
    /\b(?:javascript|vbscript)\s*:/i.test(markup) ||
    /@import\b/i.test(markup) ||
    /\bexpression\s*\(/i.test(markup) ||
    hasCssEscapeInStyle(markup)
  ) {
    return false
  }
  if (hasExternalUrlReference(markup) || hasExternalHrefOrSrc(markup)) {
    return false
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

/** Settles once every icon capture started so far has finished; for tests and shutdown. */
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
  const run = captureNow(key, url, grant, accessToken).catch(() => undefined)
  const tracked = run.finally(() => captures.delete(tracked))
  captures.add(tracked)
  return tracked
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
    signal: deadline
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
