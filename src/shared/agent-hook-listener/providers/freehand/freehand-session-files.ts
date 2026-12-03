// Freehand hooks omit user prompt text, model, and final reply; read bounded session files safely.
import { createHash } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { scanFileRegionsBackward } from '../../reverse-file-region-scan'

const FREEHAND_SESSION_ID_MAX_LENGTH = 512
const FREEHAND_MESSAGES_MAX_BYTES = 2 * 1024 * 1024
const FREEHAND_CONFIG_MAX_BYTES = 64 * 1024
const FREEHAND_JOURNAL_CHUNK_BYTES = 64 * 1024
const FREEHAND_JOURNAL_MAX_SCAN_BYTES = 4 * 1024 * 1024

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

function readBoundedJson(filePath: string, maxBytes: number): unknown {
  let size = 0
  try {
    size = statSync(filePath).size
  } catch {
    return null
  }
  if (size <= 0 || size > maxBytes) {
    return null
  }
  try {
    return JSON.parse(readFileSync(filePath, 'utf8'))
  } catch {
    return null
  }
}

function readLastPromptFromMessagesJson(
  sessionDir: string,
  sessionId: string
): FreehandUserPromptEvidence | null {
  const parsed = readBoundedJson(join(sessionDir, 'messages.json'), FREEHAND_MESSAGES_MAX_BYTES)
  if (!Array.isArray(parsed)) {
    return null
  }
  for (let index = parsed.length - 1; index >= 0; index -= 1) {
    const entry = parsed[index]
    if (!isRecord(entry) || typeof entry.text !== 'string') {
      continue
    }
    const text = stripFreehandContextBlock(entry.text)
    if (!text) {
      continue
    }
    return {
      text,
      interactionKey: buildInteractionKey(
        'messages',
        sessionId,
        `${index}:${String(entry.time ?? '')}:${text}`
      )
    }
  }
  return null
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
    scanFileRegionsBackward(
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
          if (!isRecord(entry) || entry.kind !== targetKind) {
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
  const parsed = readBoundedJson(join(sessionDir, 'config.json'), FREEHAND_CONFIG_MAX_BYTES)
  if (!isRecord(parsed) || typeof parsed.model !== 'string') {
    return undefined
  }
  const trimmed = parsed.model.trim()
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
