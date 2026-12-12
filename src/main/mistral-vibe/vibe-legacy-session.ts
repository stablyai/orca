import { constants, type Stats } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { isWslUncPath } from '../../shared/file-access/wsl-paths'
import { LOCAL_READ_OPEN_FLAGS } from '../filesystem/local-file-io/local-regular-file-read'
import { parseSshTranscriptPath } from '../native-chat/transcript-filesystem/ssh-transcript-path'
import {
  openTranscriptReadStream,
  wslGatedLstat
} from '../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import { VIBE_HISTORY_MAX_BYTES } from './vibe-history-pages'
import { checkVibeStoreDirectory, readVibeStoreJson } from './vibe-store-json'
import { isVibeSourceFileError, VibeStoredSessionError } from './vibe-stored-session-error'
import { isVibeObject, vibeObject, type VibeObject } from './vibe-wire-values'

/** Vibe copies such a session into a new unified one on resume, under another ID. */
export const VIBE_LEGACY_CHAT_REFUSAL =
  'Mistral Vibe saved this conversation in its earlier session format, which Chat cannot continue. Resume it in a terminal: Vibe copies it into a new conversation.'

export const VIBE_LEGACY_META = 'meta.json'
export const VIBE_LEGACY_MESSAGES = 'messages.jsonl'

// Vibe names the folder `<session_prefix>_<YYYYMMDD>_<HHMMSS>_<first 8 of the id>`.
const LEGACY_FOLDER = /^(.+)_\d{8}_\d{6}_([A-Za-z0-9-]{1,8})$/
// meta.json also holds the system prompt and every tool schema.
const META_LIMIT = 32 * 1024 * 1024
const READ_CHUNK_BYTES = 64 * 1024

export function vibeLegacyFolderShortId(directory: string): string | null {
  return LEGACY_FOLDER.exec(basename(directory))?.[2] ?? null
}

export function vibeLegacyFolderPrefix(directory: string): string | undefined {
  return LEGACY_FOLDER.exec(basename(directory))?.[1]
}

export function isVibeLegacyMetaPath(path: string): boolean {
  return basename(path) === VIBE_LEGACY_META && vibeLegacyFolderShortId(dirname(path)) !== null
}

export type VibeLegacyMeta = {
  sessionId: string
  parentSessionId: string | null
  title: string | null
  cwd: string | null
  model: string | null
  startMs: number | null
  endMs: number | null
  totalMessages: number | null
  totalTokens: number
}

const text = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() ? value : null

function time(value: unknown): number | null {
  const ms = typeof value === 'string' ? Date.parse(value) : Number.NaN
  return Number.isFinite(ms) ? ms : null
}

const count = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0

export async function readVibeLegacyMeta(
  directory: string,
  signal?: AbortSignal
): Promise<VibeLegacyMeta> {
  const shortId = vibeLegacyFolderShortId(directory)
  if (!shortId) {
    throw new SyntaxError('Invalid Vibe session folder')
  }
  // lstat, as Vibe refuses linked session folders and records too.
  await checkVibeStoreDirectory(directory, signal)
  const meta = vibeObject(
    await readVibeStoreJson(join(directory, VIBE_LEGACY_META), META_LIMIT, signal)
  )
  const sessionId = meta.session_id
  if (typeof sessionId !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(sessionId)) {
    throw new SyntaxError('Vibe session record has no usable session ID')
  }
  // Vibe finds a session by this suffix, so a folder that disagrees is not that session's.
  if (sessionId.slice(0, 8) !== shortId) {
    throw new SyntaxError('Vibe session folder belongs to another session')
  }
  const environment = isVibeObject(meta.environment) ? meta.environment : {}
  const stats = isVibeObject(meta.stats) ? meta.stats : {}
  const config = isVibeObject(meta.config) ? meta.config : {}
  return {
    sessionId,
    parentSessionId: text(meta.parent_session_id),
    title: text(meta.title),
    cwd: text(environment.working_directory),
    model: text(config.active_model),
    startMs: time(meta.start_time),
    endMs: time(meta.end_time),
    totalMessages:
      typeof meta.total_messages === 'number' && Number.isInteger(meta.total_messages)
        ? Math.max(0, meta.total_messages)
        : null,
    totalTokens: count(stats.session_prompt_tokens) + count(stats.session_completion_tokens)
  }
}

/** Reads the file lstat saw: a link swapped in afterwards is refused, not followed. */
async function* pinnedFileChunks(
  path: string,
  seen: Stats,
  signal?: AbortSignal
): AsyncGenerator<Buffer> {
  signal?.throwIfAborted()
  const handle = await open(path, LOCAL_READ_OPEN_FLAGS | (constants.O_NOFOLLOW ?? 0)).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === 'ELOOP') {
        throw new SyntaxError('Invalid Vibe session file')
      }
      throw error
    }
  )
  try {
    const opened = await handle.stat()
    if (
      !opened.isFile() ||
      opened.dev !== seen.dev ||
      opened.ino !== seen.ino ||
      opened.nlink !== 1
    ) {
      throw new SyntaxError('Invalid Vibe session file')
    }
    for (let position = 0; ;) {
      signal?.throwIfAborted()
      const buffer = Buffer.allocUnsafe(READ_CHUNK_BYTES)
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, position)
      if (bytesRead === 0) {
        return
      }
      position += bytesRead
      yield buffer.subarray(0, bytesRead)
    }
  } finally {
    await handle.close()
  }
}

/** One record per line; Vibe rejects the whole conversation when any line is damaged. */
export async function* readVibeLegacyRecords(
  directory: string,
  signal?: AbortSignal
): AsyncGenerator<VibeObject> {
  const path = join(directory, VIBE_LEGACY_MESSAGES)
  // WSL and SSH paths have no local handle to pin; they stay on the gated reader.
  const native = !isWslUncPath(path) && !parseSshTranscriptPath(path)
  const stat = await (native ? lstat(path) : wslGatedLstat(path, 'scan', signal)).catch(
    (error: NodeJS.ErrnoException) => {
      signal?.throwIfAborted()
      if (error.code !== 'ENOENT') {
        throw error
      }
      // A finished session never gains its log later, so this is not a retryable miss.
      throw new SyntaxError('Vibe conversation has no saved messages')
    }
  )
  if (!stat.isFile() || (native && stat.nlink !== 1)) {
    throw new SyntaxError('Invalid Vibe session file')
  }
  const decoder = new TextDecoder('utf-8')
  let pending = ''
  let bytes = 0
  const record = (line: string): VibeObject | null => {
    if (!line.trim()) {
      return null
    }
    let value: unknown
    try {
      value = JSON.parse(line)
    } catch {
      throw new SyntaxError('Vibe conversation record is damaged')
    }
    if (!isVibeObject(value)) {
      throw new SyntaxError('Vibe conversation record is damaged')
    }
    return value
  }
  try {
    const chunks = native
      ? pinnedFileChunks(path, stat, signal)
      : openTranscriptReadStream(path, {}, 'scan', signal)
    for await (const chunk of chunks) {
      const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))
      bytes += data.length
      if (bytes > VIBE_HISTORY_MAX_BYTES) {
        throw new VibeStoredSessionError('Vibe conversation exceeds the history read limit')
      }
      pending += decoder.decode(data, { stream: true })
      const lines = pending.split('\n')
      pending = lines.pop() ?? ''
      for (const line of lines) {
        const value = record(line)
        if (value) {
          yield value
        }
      }
    }
  } catch (error) {
    signal?.throwIfAborted()
    if (isVibeSourceFileError(error)) {
      // A handle read reports no path.
      error.path ??= path
    }
    throw error
  }
  const last = record(pending + decoder.decode())
  if (last) {
    yield last
  }
}
