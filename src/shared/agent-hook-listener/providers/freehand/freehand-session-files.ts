// Freehand hooks omit user prompt text, model, and final reply; read bounded session files safely.
import { createHash } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { scanFileRegionsBackward } from '../../reverse-file-region-scan'

const FREEHAND_SESSION_ID_MAX_LENGTH = 512
const FREEHAND_MESSAGES_MAX_BYTES = 2 * 1024 * 1024
const FREEHAND_CONFIG_MAX_BYTES = 64 * 1024
const FREEHAND_JOURNAL_CHUNK_BYTES = 64 * 1024
const FREEHAND_JOURNAL_MAX_SCAN_BYTES = 4 * 1024 * 1024
export const FREEHAND_MESSAGES_PROMPT_CACHE_MAX_ENTRIES = 64

type FreehandMessagesPromptCacheEntry = {
  sessionId: string
  mtimeMs: number
  size: number
  prompt: FreehandUserPromptEvidence | null
}

const messagesPromptCache = new Map<string, FreehandMessagesPromptCacheEntry>()

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function resolveFreehandSessionsDir(
  env: NodeJS.ProcessEnv = process.env,
  homeDir: string = homedir()
): string {
  const explicit = env.FREEHAND_HOME?.trim()
  return explicit ? join(explicit, 'sessions') : join(homeDir, '.freehand', 'sessions')
}

export function isSafeFreehandSessionId(value: unknown): value is string {
  if (typeof value !== 'string') {
    return false
  }
  const trimmed = value.trim()
  if (trimmed.length === 0 || trimmed.length > FREEHAND_SESSION_ID_MAX_LENGTH) {
    return false
  }
  // Session IDs are timestamp-hex slugs (e.g. 20261203-130259-972b6d); reject separators and traversal.
  return /^[A-Za-z0-9_.:-]+$/.test(trimmed) && trimmed !== '.' && trimmed !== '..'
}

/** Strips the injected `<context>...</context>` preamble Freehand puts before the first user message. */
export function stripFreehandContextBlock(text: string): string {
  const trimmed = text.trim()
  if (!trimmed.startsWith('<context>')) {
    return trimmed
  }
  const closeIdx = trimmed.indexOf('</context>')
  return closeIdx === -1 ? '' : trimmed.slice(closeIdx + '</context>'.length).trim()
}

export type FreehandUserPromptEvidence = {
  text: string
  interactionKey: string
}

export type FreehandSessionTurnSnapshot = {
  prompt: FreehandUserPromptEvidence | null
  model?: string
  lastAssistantMessage?: string
}

function buildInteractionKey(
  source: 'messages' | 'journal',
  sessionId: string,
  salt: string
): string {
  return [
    'freehand-session',
    source,
    createHash('sha256').update(sessionId).digest('hex').slice(0, 12),
    createHash('sha256').update(salt).digest('hex').slice(0, 12)
  ].join('-')
}

export function extractFreehandMessageRecords(parsed: unknown): readonly unknown[] | null {
  if (Array.isArray(parsed)) {
    return parsed
  }
  if (!isRecord(parsed)) {
    return null
  }
  if (Array.isArray(parsed.messages)) {
    return parsed.messages
  }
  if (Array.isArray(parsed.items)) {
    return parsed.items
  }
  return null
}

type BoundedJsonRead =
  | { status: 'missing' }
  | { status: 'unchanged' }
  | { status: 'loaded'; mtimeMs: number; size: number; data: unknown }

function readBoundedJson(
  filePath: string,
  maxBytes: number,
  unchangedIf?: { mtimeMs: number; size: number }
): BoundedJsonRead {
  let stat: { mtimeMs: number; size: number }
  try {
    stat = statSync(filePath)
  } catch {
    return { status: 'missing' }
  }
  if (stat.size <= 0 || stat.size > maxBytes) {
    return { status: 'missing' }
  }
  if (unchangedIf && unchangedIf.mtimeMs === stat.mtimeMs && unchangedIf.size === stat.size) {
    return { status: 'unchanged' }
  }
  try {
    return {
      status: 'loaded',
      mtimeMs: stat.mtimeMs,
      size: stat.size,
      data: JSON.parse(readFileSync(filePath, 'utf8'))
    }
  } catch {
    return { status: 'loaded', mtimeMs: stat.mtimeMs, size: stat.size, data: null }
  }
}

function setMessagesPromptCache(
  messagesPath: string,
  entry: FreehandMessagesPromptCacheEntry
): void {
  messagesPromptCache.delete(messagesPath)
  messagesPromptCache.set(messagesPath, entry)
  while (messagesPromptCache.size > FREEHAND_MESSAGES_PROMPT_CACHE_MAX_ENTRIES) {
    const oldestKey = messagesPromptCache.keys().next().value
    if (oldestKey === undefined) {
      break
    }
    messagesPromptCache.delete(oldestKey)
  }
}

function readLastPromptFromMessagesJson(
  sessionDir: string,
  sessionId: string
): FreehandUserPromptEvidence | null {
  const messagesPath = resolve(sessionDir, 'messages.json')
  const cached = messagesPromptCache.get(messagesPath)
  const cachedForSession = cached && cached.sessionId === sessionId ? cached : undefined
  const result = readBoundedJson(messagesPath, FREEHAND_MESSAGES_MAX_BYTES, cachedForSession)
  if (result.status === 'missing') {
    messagesPromptCache.delete(messagesPath)
    return null
  }
  if (result.status === 'unchanged' && cachedForSession) {
    setMessagesPromptCache(messagesPath, cachedForSession)
    return cachedForSession.prompt
  }
  if (result.status !== 'loaded') {
    return null
  }
  const records = extractFreehandMessageRecords(result.data)
  let prompt: FreehandUserPromptEvidence | null = null
  if (records) {
    for (let index = records.length - 1; index >= 0; index -= 1) {
      const entry = records[index]
      if (!isRecord(entry) || typeof entry.text !== 'string') {
        continue
      }
      const text = stripFreehandContextBlock(entry.text)
      if (!text) {
        continue
      }
      prompt = {
        text,
        interactionKey: buildInteractionKey(
          'messages',
          sessionId,
          `${index}:${String(entry.time ?? '')}:${text}`
        )
      }
      break
    }
  }
  setMessagesPromptCache(messagesPath, {
    sessionId,
    mtimeMs: result.mtimeMs,
    size: result.size,
    prompt
  })
  return prompt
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
): { text: string; interactionKey: string } | null {
  return (
    scanFileRegionsBackward<{ text: string; interactionKey: string } | null>(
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
          return {
            text,
            interactionKey: buildInteractionKey(
              'journal',
              sessionId,
              `${lineByteOffset(lines, index, regionPosition)}:${text}`
            )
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
  const sessionDir = join(resolveFreehandSessionsDir(options.env, options.homeDir), sessionId)
  const journalPath = join(sessionDir, 'log', 'journal.jsonl')
  const prompt =
    readLastPromptFromMessagesJson(sessionDir, sessionId) ??
    readLastJournalEvent(journalPath, sessionId, 'user')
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
