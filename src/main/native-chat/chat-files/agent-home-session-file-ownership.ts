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

async function readRegularFileBounded(
  filePath: string
): Promise<{ text: string; mtimeMs: number } | null> {
  let handle: Awaited<ReturnType<typeof open>> | null = null
  try {
    const pre = await lstat(filePath)
    if (
      pre.isSymbolicLink() ||
      !pre.isFile() ||
      pre.size <= 0 ||
      pre.size >= MAX_SESSION_FILE_BYTES
    ) {
      return null
    }
    handle = await open(filePath, OPEN_NOFOLLOW)
    const st = await handle.stat()
    if (!st.isFile() || st.size <= 0 || st.size >= MAX_SESSION_FILE_BYTES) {
      return null
    }
    const buf = Buffer.allocUnsafe(MAX_SESSION_FILE_BYTES)
    let offset = 0
    for (let n = 1; n > 0 && offset < MAX_SESSION_FILE_BYTES; offset += n) {
      n = (await handle.read(buf, offset, MAX_SESSION_FILE_BYTES - offset, offset)).bytesRead
    }
    return offset > 0 && offset < MAX_SESSION_FILE_BYTES
      ? { text: buf.subarray(0, offset).toString('utf-8'), mtimeMs: st.mtimeMs }
      : null
  } catch {
    return null
  } finally {
    await handle?.close().catch(() => undefined)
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
  nowMs: number
): Promise<boolean> {
  const file = await readRegularFileBounded(filePath)
  const record = file ? parseOrcaSessionObject(file.text) : null
  if (!file || !record) {
    return false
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
