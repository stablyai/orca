// Ownership classification for Orca-written per-chat session files inside agent homes.

import { constants } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import { isAbsolute, resolve } from 'node:path'
import {
  ORCA_AGENT_SESSION_TOOL_TOKEN_ENV,
  SHARED_TOOL_PROCESS_BOT_FIELD,
  SHARED_TOOL_PROCESS_VISUALS_PROMPT_FIELD
} from '../../../shared/agent-session/lifecycle/launch/agent-session-caller-env'

const MAX_SESSION_FILE_BYTES = 64 * 1024
const CLOSED_BOT_MARK_MS = 7 * 86_400_000
const OPEN_NOFOLLOW = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)

export const normalizeHomePath = (p: string, platform: NodeJS.Platform): string =>
  platform === 'win32' ? resolve(p).toLowerCase() : resolve(p)

export type SessionFileIdentity = { dev: bigint; ino: bigint }

function sameSessionFileIdentity(left: SessionFileIdentity, right: SessionFileIdentity): boolean {
  // Without inode numbers (Windows) the identity cannot be confirmed; refuse rather than guess.
  return left.ino !== 0n && right.ino !== 0n && left.dev === right.dev && left.ino === right.ino
}

async function readRegularFileBounded(filePath: string): Promise<{
  text: string
  mtimeMs: number
  identity: SessionFileIdentity
  handle: Awaited<ReturnType<typeof open>>
} | null> {
  let handle: Awaited<ReturnType<typeof open>> | null = null
  try {
    const pre = await lstat(filePath, { bigint: true })
    if (
      pre.isSymbolicLink() ||
      !pre.isFile() ||
      pre.size <= 0 ||
      pre.size >= MAX_SESSION_FILE_BYTES
    ) {
      return null
    }
    handle = await open(filePath, OPEN_NOFOLLOW)
    const st = await handle.stat({ bigint: true })
    if (!st.isFile() || st.size <= 0 || st.size >= MAX_SESSION_FILE_BYTES) {
      await handle.close().catch(() => undefined)
      return null
    }
    // Bind the bytes to the file lstat saw: a swap between lstat and open must not be read
    // as the checked file (on win32 without O_NOFOLLOW the open can also land on a symlink
    // target, which the identity comparison rejects).
    const identity: SessionFileIdentity = { dev: st.dev, ino: st.ino }
    if (!sameSessionFileIdentity({ dev: pre.dev, ino: pre.ino }, identity)) {
      await handle.close().catch(() => undefined)
      return null
    }
    const buf = Buffer.allocUnsafe(MAX_SESSION_FILE_BYTES)
    let offset = 0
    for (let n = 1; n > 0 && offset < MAX_SESSION_FILE_BYTES; offset += n) {
      n = (await handle.read(buf, offset, MAX_SESSION_FILE_BYTES - offset, offset)).bytesRead
    }
    if (offset > 0 && offset < MAX_SESSION_FILE_BYTES) {
      // Keep the handle open: while it lives the inode cannot be reused by a replacement
      // file, so the pre-unlink identity re-check cannot be fooled. The caller owns closing.
      return handle
        ? {
            text: buf.subarray(0, offset).toString('utf-8'),
            mtimeMs: Number(st.mtimeMs),
            identity,
            handle
          }
        : null
    }
    await handle?.close().catch(() => undefined)
    return null
  } catch {
    await handle?.close().catch(() => undefined)
    return null
  }
}

/** Re-verify at unlink time that the path still names the exact file that was classified. */
export async function sessionFileStillMatchesIdentity(
  filePath: string,
  expected: SessionFileIdentity
): Promise<boolean> {
  try {
    const now = await lstat(filePath, { bigint: true })
    return (
      !now.isSymbolicLink() &&
      now.isFile() &&
      sameSessionFileIdentity({ dev: now.dev, ino: now.ino }, expected)
    )
  } catch {
    return false
  }
}

function parseOrcaSessionObject(text: string): Record<string, string | null> | null {
  try {
    const parsed: unknown = JSON.parse(text)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return null
    }
    const out: Record<string, string | null> = {}
    for (const [k, v] of Object.entries(parsed)) {
      if (
        (k !== SHARED_TOOL_PROCESS_BOT_FIELD &&
          k !== SHARED_TOOL_PROCESS_VISUALS_PROMPT_FIELD &&
          !k.startsWith('ORCA_')) ||
        (typeof v !== 'string' && v !== null)
      ) {
        return null
      }
      out[k] = v
    }
    return Object.keys(out).length > 0 ? out : null
  } catch {
    return null
  }
}

export async function isRemovableOrcaSessionFile(
  filePath: string,
  stateDirectory: string,
  platform: NodeJS.Platform,
  isTokenLive: (token: string) => boolean,
  nowMs: number,
  identityOut?: {
    identity: SessionFileIdentity | null
    handle?: Awaited<ReturnType<typeof open>> | null
  }
): Promise<boolean> {
  const file = await readRegularFileBounded(filePath)
  const record = file ? parseOrcaSessionObject(file.text) : null
  if (!file || !record) {
    if (file) {
      await file.handle.close().catch(() => undefined)
    }
    return false
  }
  if (identityOut) {
    identityOut.identity = file.identity
    identityOut.handle = file.handle
  } else {
    await file.handle.close().catch(() => undefined)
  }
  // Any bot session file (closed stub or crash leftover) keeps its 7-day refusal window.
  if (record[SHARED_TOOL_PROCESS_BOT_FIELD] === '1') {
    if (nowMs - file.mtimeMs < CLOSED_BOT_MARK_MS || Object.keys(record).length === 1) {
      return nowMs - file.mtimeMs >= CLOSED_BOT_MARK_MS
    }
  }
  const fileUserData = record.ORCA_USER_DATA_PATH
  const rawToken = record[ORCA_AGENT_SESSION_TOOL_TOKEN_ENV]
  return (
    typeof fileUserData === 'string' &&
    fileUserData.trim().length > 0 &&
    isAbsolute(fileUserData) &&
    normalizeHomePath(fileUserData, platform) === normalizeHomePath(stateDirectory, platform) &&
    typeof rawToken === 'string' &&
    rawToken.trim().length > 0 &&
    !isTokenLive(rawToken.trim())
  )
}
