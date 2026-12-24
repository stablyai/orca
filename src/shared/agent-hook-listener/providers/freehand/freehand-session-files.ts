// Freehand hooks omit user prompt text, model, and final reply; read bounded session files safely.
import { closeSync, fstatSync, openSync, readSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { REGULAR_FILE_OPEN_FLAGS, scanFileRegionsBackward } from '../../reverse-file-region-scan'
import {
  buildFreehandInteractionKey,
  extractFreehandMessageRecords,
  findLastFreehandMessagesPrompt,
  FREEHAND_MESSAGES_PROMPT_CACHE_MAX_ENTRIES,
  isRecord,
  isSafeFreehandSessionId,
  normalizeFreehandEpochMs,
  reconcileFreehandJournalPrompt,
  reconcileFreehandMessagesPrompt,
  setBoundedMapEntry,
  stripFreehandContextBlock,
  touchFreehandPromptAnchor,
  type FreehandUserPromptEvidence,
  type JournalPromptRecord,
  type MessagesPromptRecord
} from './freehand-prompt-reconciliation'

export {
  extractFreehandMessageRecords,
  FREEHAND_MESSAGES_PROMPT_CACHE_MAX_ENTRIES,
  isSafeFreehandSessionId,
  stripFreehandContextBlock,
  type FreehandUserPromptEvidence
}

const FREEHAND_MESSAGES_MAX_BYTES = 2 * 1024 * 1024
const FREEHAND_CONFIG_MAX_BYTES = 64 * 1024
const FREEHAND_JOURNAL_CHUNK_BYTES = 64 * 1024
const FREEHAND_JOURNAL_MAX_SCAN_BYTES = 4 * 1024 * 1024
type FreehandMessagesPromptCacheEntry = {
  sessionId: string
  mtimeMs: number
  size: number
  prompt: FreehandUserPromptEvidence | null
}

const messagesPromptCache = new Map<string, FreehandMessagesPromptCacheEntry>()

export function resolveFreehandSessionsDir(
  env: NodeJS.ProcessEnv = process.env,
  homeDir: string = homedir()
): string {
  const explicit = env.FREEHAND_HOME?.trim()
  return explicit ? join(explicit, 'sessions') : join(homeDir, '.freehand', 'sessions')
}

export type FreehandSessionTurnSnapshot = {
  prompt: FreehandUserPromptEvidence | null
  model?: string
  lastAssistantMessage?: string
}

type BoundedJsonRead =
  | { status: 'missing' }
  | { status: 'unchanged' }
  | { status: 'loaded'; stat: { mtimeMs: number; size: number } | null; data: unknown }

function readBoundedJson(
  filePath: string,
  maxBytes: number,
  unchangedIf?: { mtimeMs: number; size: number }
): BoundedJsonRead {
  let fd: number
  try {
    // O_NONBLOCK + fstat avoids FIFO blocking and enforces maxBytes on the opened descriptor.
    fd = openSync(filePath, REGULAR_FILE_OPEN_FLAGS)
  } catch {
    return { status: 'missing' }
  }
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.size <= 0 || stat.size > maxBytes) {
      return { status: 'missing' }
    }
    if (unchangedIf && unchangedIf.mtimeMs === stat.mtimeMs && unchangedIf.size === stat.size) {
      return { status: 'unchanged' }
    }
    const maxRead = maxBytes + 1
    const chunkSize = Math.min(Math.max(stat.size + 1, 4096), FREEHAND_JOURNAL_CHUNK_BYTES, maxRead)
    const scratch = Buffer.allocUnsafe(chunkSize)
    const chunks: Buffer[] = []
    let totalBytes = 0
    while (totalBytes < maxRead) {
      const want = Math.min(scratch.length, maxRead - totalBytes)
      const bytesRead = readSync(fd, scratch, 0, want, null)
      if (bytesRead === 0) {
        break
      }
      chunks.push(Buffer.from(scratch.subarray(0, bytesRead)))
      totalBytes += bytesRead
    }
    if (totalBytes === 0 || totalBytes > maxBytes) {
      return { status: 'missing' }
    }
    const stableStat = totalBytes === stat.size ? { mtimeMs: stat.mtimeMs, size: stat.size } : null
    const raw = (chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks, totalBytes)).toString(
      'utf8'
    )
    try {
      return {
        status: 'loaded',
        stat: stableStat,
        data: JSON.parse(raw)
      }
    } catch {
      // Mid-write mutation: skip caching so the next hook retries the completed file.
      return stableStat ? { status: 'loaded', stat: stableStat, data: null } : { status: 'missing' }
    }
  } catch {
    return { status: 'missing' }
  } finally {
    closeSync(fd)
  }
}

type MessagesPromptLookup =
  | { hit: true; prompt: FreehandUserPromptEvidence | null }
  | {
      hit: false
      messagesPath: string
      stat: { mtimeMs: number; size: number } | null
      prompt: MessagesPromptRecord | null
    }

function readLastPromptFromMessagesJson(
  sessionDir: string,
  sessionId: string
): MessagesPromptLookup {
  const messagesPath = resolve(sessionDir, 'messages.json')
  const cached = messagesPromptCache.get(messagesPath)
  const cachedForSession = cached && cached.sessionId === sessionId ? cached : undefined
  const result = readBoundedJson(messagesPath, FREEHAND_MESSAGES_MAX_BYTES, cachedForSession)
  if (result.status === 'missing') {
    messagesPromptCache.delete(messagesPath)
    return { hit: false, messagesPath, stat: null, prompt: null }
  }
  if (result.status === 'unchanged' && cachedForSession) {
    setBoundedMapEntry(messagesPromptCache, messagesPath, cachedForSession)
    return { hit: true, prompt: cachedForSession.prompt }
  }
  if (result.status !== 'loaded') {
    return { hit: false, messagesPath, stat: null, prompt: null }
  }
  return {
    hit: false,
    messagesPath,
    stat: result.stat,
    prompt: findLastFreehandMessagesPrompt(result.data, sessionId)
  }
}

function lineByteOffset(lines: readonly string[], index: number, regionPosition: number): number {
  let offset = regionPosition
  for (let i = 0; i < index; i += 1) {
    offset += Buffer.byteLength(lines[i] ?? '', 'utf8') + 1
  }
  return offset
}

function readLastJournalEvent(
  journalPath: string,
  sessionId: string,
  targetKind: 'user' | 'assistant'
): JournalPromptRecord | null {
  return (
    scanFileRegionsBackward<JournalPromptRecord | null>(
      journalPath,
      { chunkBytes: FREEHAND_JOURNAL_CHUNK_BYTES, maxScanBytes: FREEHAND_JOURNAL_MAX_SCAN_BYTES },
      (region, regionPosition) => {
        const lines = region.toString('utf8').split('\n')
        for (let index = lines.length - 1; index >= 0; index -= 1) {
          let entry: unknown
          try {
            entry = JSON.parse(lines[index] ?? '')
          } catch {
            continue
          }
          if (!isRecord(entry)) {
            continue
          }
          if (targetKind === 'assistant' && entry.kind === 'user' && entry.context_only !== true) {
            // Stop at the latest non-context user turn so an older turn's reply cannot leak forward.
            return null
          }
          if (entry.kind !== targetKind) {
            continue
          }
          if (targetKind === 'user' && entry.context_only === true) {
            continue
          }
          if (typeof entry.text !== 'string') {
            continue
          }
          const text =
            targetKind === 'user' ? stripFreehandContextBlock(entry.text) : entry.text.trim()
          if (!text) {
            continue
          }
          const byteOffset = lineByteOffset(lines, index, regionPosition)
          return {
            text,
            timestampMs: normalizeFreehandEpochMs(entry.ts),
            byteOffset,
            interactionKey: buildFreehandInteractionKey(sessionId, `journal:${byteOffset}:${text}`)
          }
        }
        return undefined
      }
    ) ?? null
  )
}

function readSessionModel(sessionDir: string): string | undefined {
  const result = readBoundedJson(join(sessionDir, 'config.json'), FREEHAND_CONFIG_MAX_BYTES)
  if (
    result.status !== 'loaded' ||
    !isRecord(result.data) ||
    typeof result.data.model !== 'string'
  ) {
    return undefined
  }
  const trimmed = result.data.model.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

export function readFreehandSessionTurnSnapshot(
  hookPayload: Record<string, unknown>,
  options: { includeLastAssistantMessage?: boolean; env?: NodeJS.ProcessEnv; homeDir?: string } = {}
): FreehandSessionTurnSnapshot {
  const rawSession = hookPayload.session ?? hookPayload.session_id ?? hookPayload.sessionId
  if (!isSafeFreehandSessionId(rawSession)) {
    return { prompt: null }
  }
  const sessionId = rawSession.trim()
  const sessionDir = resolve(resolveFreehandSessionsDir(options.env, options.homeDir), sessionId)
  const journalPath = join(sessionDir, 'log', 'journal.jsonl')
  const messagesLookup = readLastPromptFromMessagesJson(sessionDir, sessionId)
  let prompt: FreehandUserPromptEvidence | null
  if (messagesLookup.hit && messagesLookup.prompt !== null) {
    touchFreehandPromptAnchor(sessionDir, sessionId)
    prompt = messagesLookup.prompt
  } else {
    const journalUser = readLastJournalEvent(journalPath, sessionId, 'user')
    const reconciledPrompt =
      !messagesLookup.hit && messagesLookup.prompt
        ? reconcileFreehandMessagesPrompt(sessionDir, sessionId, messagesLookup.prompt, journalUser)
        : null
    if (!messagesLookup.hit && messagesLookup.stat) {
      setBoundedMapEntry(messagesPromptCache, messagesLookup.messagesPath, {
        sessionId,
        mtimeMs: messagesLookup.stat.mtimeMs,
        size: messagesLookup.stat.size,
        prompt: reconciledPrompt
      })
    }
    prompt =
      reconciledPrompt ??
      (journalUser ? reconcileFreehandJournalPrompt(sessionDir, sessionId, journalUser) : null)
  }
  const model = readSessionModel(sessionDir)
  const lastAssistantMessage = options.includeLastAssistantMessage
    ? readLastJournalEvent(journalPath, sessionId, 'assistant')?.text
    : undefined
  return {
    prompt,
    ...(model ? { model } : {}),
    ...(lastAssistantMessage ? { lastAssistantMessage } : {})
  }
}
