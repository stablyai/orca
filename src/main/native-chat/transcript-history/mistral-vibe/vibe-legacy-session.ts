// COMPAT(vibe-session-logs): Older Vibe sessions live in meta.json and messages.jsonl. Remove once all supported sessions have unified copies.
import { basename, dirname, join } from 'node:path'
import { NOT_PINNED_REGULAR_FILE } from '../../transcript-filesystem/process/pinned-regular-file'
import {
  openTranscriptReadStream,
  wslGatedLstat
} from '../../transcript-filesystem/wsl-transcript-fs-access'
import { VIBE_HISTORY_MAX_BYTES } from './vibe-history-pages'
import { createVibeLegacyLogDecoder } from './vibe-legacy-log-text'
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

/** One record per line; Vibe rejects the whole conversation when any line is damaged. */
export async function* readVibeLegacyRecords(
  directory: string,
  signal?: AbortSignal
): AsyncGenerator<VibeObject> {
  const path = join(directory, VIBE_LEGACY_MESSAGES)
  const stat = await wslGatedLstat(path, 'scan', signal).catch((error: NodeJS.ErrnoException) => {
    signal?.throwIfAborted()
    if (error.code !== 'ENOENT') {
      throw error
    }
    // A finished session never gains its log later, so this is not a retryable miss.
    throw new SyntaxError('Vibe conversation has no saved messages')
  })
  if (!stat.isFile()) {
    throw new SyntaxError('Invalid Vibe session file')
  }
  const decoder = createVibeLegacyLogDecoder()
  let pending: string[] = []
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
    // The opener, local or the WSL helper, checks the handle it reads from.
    const chunks = openTranscriptReadStream(path, { regularFile: true }, 'scan', signal)
    for await (const chunk of chunks) {
      const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))
      bytes += data.length
      if (bytes > VIBE_HISTORY_MAX_BYTES) {
        throw new VibeStoredSessionError('Vibe conversation exceeds the history read limit')
      }
      // Search only the new text: an unfinished line is kept in pieces, never rescanned.
      const text = decoder.write(data)
      let start = 0
      for (let end = text.indexOf('\n'); end !== -1; end = text.indexOf('\n', start)) {
        pending.push(text.slice(start, end))
        const value = record(pending.join(''))
        pending = []
        start = end + 1
        if (value) {
          yield value
        }
      }
      if (start < text.length) {
        pending.push(text.slice(start))
      }
    }
  } catch (error) {
    signal?.throwIfAborted()
    if (error instanceof Error && 'code' in error && error.code === NOT_PINNED_REGULAR_FILE) {
      throw new SyntaxError('Invalid Vibe session file')
    }
    if (isVibeSourceFileError(error)) {
      // A handle read reports no path.
      error.path ??= path
    }
    throw error
  }
  const last = record(pending.join('') + decoder.end())
  if (last) {
    yield last
  }
}
