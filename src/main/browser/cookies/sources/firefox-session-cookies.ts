import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { lz4DecompressBlock } from '../../../daemon/sessions/checkpoint-lz4-block'
import { errnoCode } from './firefox-profiles-ini'

export type FirefoxSessionCookie = {
  name: string
  value: string
  host: string
  path: string
  secure: boolean
  httpOnly: boolean
  sameSite: number
  originAttributes: unknown
  isPartitioned: boolean
  // Raw nsICookie expiry, in the cookie database's unit; absent for an open-ended session.
  expiry?: number
}

const MOZ_LZ4_MAGIC = Buffer.from('mozLz40\0', 'latin1')
const MOZ_LZ4_HEADER_BYTES = MOZ_LZ4_MAGIC.length + 4
// Bounds the allocation a corrupt size header could request.
const MAX_SESSION_STORE_BYTES = 256 * 1024 * 1024
// Firefox restores a session cookie without sameSite as None.
const FIREFOX_SAMESITE_NONE = 0

export function decodeMozLz4(file: Buffer): Buffer {
  if (
    file.length < MOZ_LZ4_HEADER_BYTES ||
    !file.subarray(0, MOZ_LZ4_MAGIC.length).equals(MOZ_LZ4_MAGIC)
  ) {
    throw new Error('not a mozLz4 file')
  }
  const size = file.readUInt32LE(MOZ_LZ4_MAGIC.length)
  if (size > MAX_SESSION_STORE_BYTES) {
    throw new Error(`mozLz4 payload too large: ${size} bytes`)
  }
  const decoded = lz4DecompressBlock(file.subarray(MOZ_LZ4_HEADER_BYTES), size)
  return Buffer.from(decoded.buffer, decoded.byteOffset, decoded.byteLength)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseSessionCookie(entry: unknown): FirefoxSessionCookie {
  if (!isRecord(entry)) {
    throw new Error('Invalid Firefox session cookie')
  }
  // Firefox omits empty name and path to save space.
  const { name = '', path = '', sameSite = FIREFOX_SAMESITE_NONE, expiry, originAttributes } = entry
  if (
    typeof entry.host !== 'string' ||
    !entry.host.trim() ||
    typeof entry.value !== 'string' ||
    typeof name !== 'string' ||
    typeof path !== 'string' ||
    typeof sameSite !== 'number' ||
    !Number.isInteger(sameSite) ||
    (expiry !== undefined && (typeof expiry !== 'number' || !Number.isFinite(expiry))) ||
    [entry.secure, entry.httponly, entry.isPartitioned].some(
      (flag) => flag !== undefined && typeof flag !== 'boolean'
    ) ||
    (originAttributes !== undefined &&
      (!isRecord(originAttributes) ||
        (originAttributes.partitionKey !== undefined &&
          typeof originAttributes.partitionKey !== 'string')))
  ) {
    throw new Error('Invalid Firefox session cookie')
  }
  return {
    name,
    value: entry.value,
    host: entry.host,
    path,
    secure: entry.secure === true,
    httpOnly: entry.httponly === true,
    sameSite,
    originAttributes,
    isPartitioned: entry.isPartitioned === true,
    ...(expiry !== undefined && expiry > 0 ? { expiry } : {})
  }
}

export function parseFirefoxSessionCookies(state: unknown): FirefoxSessionCookie[] {
  if (!isRecord(state) || !Array.isArray(state.cookies)) {
    throw new Error('Invalid Firefox session cookie list')
  }
  return state.cookies.map(parseSessionCookie)
}

export type FirefoxSessionStoreRead = { cookies: FirefoxSessionCookie[]; error?: string }

/** Firefox keeps session cookies only in its session store, never in cookies.sqlite. */
export async function readFirefoxSessionCookies(
  profileDir: string
): Promise<FirefoxSessionStoreRead> {
  // Only the live recovery file; Firefox drops a clean quit's session cookies unless it restores the session.
  let file: Buffer
  try {
    file = await readFile(join(profileDir, 'sessionstore-backups', 'recovery.jsonlz4'))
  } catch (err) {
    return errnoCode(err) === 'ENOENT' ? { cookies: [] } : { cookies: [], error: String(err) }
  }
  try {
    return {
      cookies: parseFirefoxSessionCookies(
        JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(decodeMozLz4(file)))
      )
    }
  } catch (err) {
    return { cookies: [], error: String(err) }
  }
}
