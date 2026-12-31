// Fetches and validates Official ACP Registry SVG marks into compact offline data URLs.

import {
  CUSTOM_ACP_ICON_SVG_DATA_PREFIX,
  isValidCustomAcpHttpsUrl,
  isValidCustomAcpSvgDataUrl
} from '#shared/acp/custom-acp-agent-icon'

const MAX_SVG_BYTES = 32 * 1024
const ICON_FETCH_TIMEOUT_MS = 5_000

const XML_PROLOG_PREFIX = /^(?:<\?xml[\s\S]*?\?>\s*|<!--[\s\S]*?-->\s*)*/i
const UNSAFE_SVG_PATTERN =
  /<\s*(?:script|foreignobject|iframe|object|embed)\b|<!(?:doctype|entity)\b|\bon[a-z]+\s*=|(?:javascript|vbscript)\s*:|data\s*:\s*text\/html/i

/** Validates an SVG document and encodes it as a base64 data URL, or returns null if unsafe/oversized. */
export function encodeSafeRegistrySvgDataUrl(rawSvg: string): string | null {
  const trimmed = rawSvg.replace(/^\uFEFF/, '').trim()
  if (trimmed.length === 0 || Buffer.byteLength(trimmed, 'utf8') > MAX_SVG_BYTES) {
    return null
  }
  const withoutProlog = trimmed.replace(XML_PROLOG_PREFIX, '')
  if (!/^<svg(?:\s|>)/i.test(withoutProlog) || !/<\/svg>\s*$/i.test(withoutProlog)) {
    return null
  }
  if (UNSAFE_SVG_PATTERN.test(trimmed)) {
    return null
  }
  const dataUrl = `${CUSTOM_ACP_ICON_SVG_DATA_PREFIX}${Buffer.from(trimmed, 'utf8').toString('base64')}`
  return isValidCustomAcpSvgDataUrl(dataUrl) ? dataUrl : null
}

async function readBoundedText(response: Response, maxBytes: number): Promise<string | null> {
  const declared = Number(response.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > maxBytes) {
    return null
  }
  if (!response.body) {
    const text = await response.text()
    return Buffer.byteLength(text, 'utf8') <= maxBytes ? text : null
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) {
        break
      }
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined)
        return null
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  return Buffer.concat(chunks, total).toString('utf8')
}

/** Best-effort fetch of a registry SVG into an offline base64 data URL; never throws. */
export async function fetchCachedRegistrySvgDataUrl(
  iconUrl: string | undefined,
  signal?: AbortSignal
): Promise<string | undefined> {
  if (!iconUrl || !isValidCustomAcpHttpsUrl(iconUrl)) {
    return undefined
  }
  const timeout = AbortSignal.timeout(ICON_FETCH_TIMEOUT_MS)
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout
  try {
    const response = await fetch(iconUrl, {
      signal: combined,
      headers: { Accept: 'image/svg+xml' }
    })
    if (!response.ok) {
      return undefined
    }
    const contentType = response.headers.get('content-type')?.toLowerCase() ?? ''
    if (contentType && !contentType.includes('svg')) {
      return undefined
    }
    const text = await readBoundedText(response, MAX_SVG_BYTES)
    if (!text) {
      return undefined
    }
    return encodeSafeRegistrySvgDataUrl(text) ?? undefined
  } catch {
    return undefined
  }
}
