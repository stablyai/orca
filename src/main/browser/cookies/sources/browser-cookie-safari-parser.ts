import { deriveUrl } from './browser-cookie-validation'
import type { ValidatedCookie } from './browser-cookie-validation'

const MAC_EPOCH_DELTA = 978_307_200

// Bits 3-4 of the record flags: 0 None, 1 Lax, 2 unset, 3 Strict (written by CFNetwork's cookie storage).
function safariSameSite(flags: number): ValidatedCookie['sameSite'] {
  switch ((flags >> 3) & 3) {
    case 0:
      return 'no_restriction'
    case 1:
      return 'lax'
    case 3:
      return 'strict'
    default:
      return 'unspecified'
  }
}

export function decodeSafariBinaryCookies(buffer: Buffer): ValidatedCookie[] {
  if (buffer.length < 8) {
    return []
  }
  if (buffer.subarray(0, 4).toString('utf8') !== 'cook') {
    return []
  }

  const pageCount = buffer.readUInt32BE(4)
  let cursor = 8
  if (cursor + pageCount * 4 > buffer.length) {
    return []
  }
  const pageSizes: number[] = []
  for (let i = 0; i < pageCount; i++) {
    pageSizes.push(buffer.readUInt32BE(cursor))
    cursor += 4
  }

  const cookies: ValidatedCookie[] = []
  for (const pageSize of pageSizes) {
    const page = buffer.subarray(cursor, cursor + pageSize)
    cursor += pageSize
    appendSafariCookies(cookies, decodeSafariPage(page))
  }
  return cookies
}

export function appendSafariCookies(
  target: ValidatedCookie[],
  cookies: readonly ValidatedCookie[]
): void {
  // Avoid the spread argument limit on large cookie lists.
  for (const cookie of cookies) {
    target.push(cookie)
  }
}

export function decodeSafariPage(page: Buffer): ValidatedCookie[] {
  if (page.length < 16) {
    return []
  }
  if (page.readUInt32BE(0) !== 0x00000100) {
    return []
  }

  const cookieCount = page.readUInt32LE(4)
  if (8 + cookieCount * 4 > page.length) {
    return []
  }
  const offsets: number[] = []
  let cursor = 8
  for (let i = 0; i < cookieCount; i++) {
    offsets.push(page.readUInt32LE(cursor))
    cursor += 4
  }

  const cookies: ValidatedCookie[] = []
  for (const offset of offsets) {
    const cookie = decodeSafariCookie(page.subarray(offset))
    if (cookie) {
      cookies.push(cookie)
    }
  }
  return cookies
}

export function decodeSafariCookie(buf: Buffer): ValidatedCookie | null {
  if (buf.length < 48) {
    return null
  }
  const size = buf.readUInt32LE(0)
  if (size < 48 || size > buf.length) {
    return null
  }

  const flags = buf.readUInt32LE(8)
  const secure = (flags & 1) !== 0
  const httpOnly = (flags & 4) !== 0
  const sameSite = safariSameSite(flags)

  const urlOffset = buf.readUInt32LE(16)
  const nameOffset = buf.readUInt32LE(20)
  const pathOffset = buf.readUInt32LE(24)
  const valueOffset = buf.readUInt32LE(28)

  // Safari dates count seconds since 2001-01-01.
  const expiration = buf.length >= 48 ? buf.readDoubleLE(40) : 0

  const name = readCString(buf, nameOffset, size)
  if (!name) {
    return null
  }
  const value = readCString(buf, valueOffset, size)
  const path = readCString(buf, pathOffset, size)
  const rawUrl = readCString(buf, urlOffset, size)
  if (value === null || path === null || rawUrl === null) {
    return null
  }

  // The binary format stores the cookie domain in its URL field.
  const domain = rawUrl.startsWith('.') ? rawUrl : rawUrl || null
  if (!domain) {
    return null
  }

  const url = deriveUrl(domain, secure)
  if (!url) {
    return null
  }

  const expirationDate = expiration > 0 ? Math.round(expiration + MAC_EPOCH_DELTA) : undefined

  return {
    url,
    name,
    value,
    domain,
    path,
    secure,
    httpOnly,
    sameSite,
    expirationDate,
    // This format has no partition field; decoded cookies are unpartitioned.
    partition: { status: 'unpartitioned' }
  }
}

export function readCString(buf: Buffer, offset: number, end: number): string | null {
  if (offset < 0 || offset >= end) {
    return null
  }
  let cursor = offset
  while (cursor < end && buf[cursor] !== 0) {
    cursor++
  }
  if (cursor >= end) {
    return null
  }
  return buf.toString('utf8', offset, cursor)
}
