// Reconcile Freehand prompt turn identities across messages.json and log/journal.jsonl fallbacks.
import { createHash } from 'node:crypto'

export const FREEHAND_MESSAGES_PROMPT_CACHE_MAX_ENTRIES = 64
const FREEHAND_SESSION_ID_MAX_LENGTH = 512
const FREEHAND_PROMPT_RECONCILE_WINDOW_MS = 5_000

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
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

export function findLastFreehandMessagesPrompt(
  parsed: unknown,
  sessionId: string
): MessagesPromptRecord | null {
  const records = extractFreehandMessageRecords(parsed)
  if (!records) {
    return null
  }
  for (let index = records.length - 1; index >= 0; index -= 1) {
    const entry = records[index]
    if (!isRecord(entry) || typeof entry.text !== 'string') {
      continue
    }
    const text = stripFreehandContextBlock(entry.text)
    if (!text) {
      continue
    }
    const rawKey = `${index}:${String(entry.time ?? '')}:${text}`
    return {
      text,
      timestampMs: normalizeFreehandEpochMs(entry.time),
      rawKey,
      interactionKey: buildFreehandInteractionKey(sessionId, `messages:${rawKey}`)
    }
  }
  return null
}

export type FreehandUserPromptEvidence = {
  text: string
  interactionKey: string
}

export type MessagesPromptRecord = {
  text: string
  timestampMs: number | null
  rawKey: string
  interactionKey: string
}

export type JournalPromptRecord = {
  text: string
  timestampMs: number | null
  byteOffset: number
  interactionKey: string
}

type FreehandPromptAnchor = {
  sessionId: string
  text: string
  timestampMs: number | null
  rawMessagesKey: string | null
  journalOffset: number | null
  previousJournalOffset: number | null
  interactionKey: string
}
const sessionPromptAnchorCache = new Map<string, FreehandPromptAnchor>()

export function setBoundedMapEntry<T>(map: Map<string, T>, key: string, entry: T): void {
  map.delete(key)
  map.set(key, entry)
  while (map.size > FREEHAND_MESSAGES_PROMPT_CACHE_MAX_ENTRIES) {
    const oldestKey = map.keys().next().value
    if (oldestKey === undefined) {
      break
    }
    map.delete(oldestKey)
  }
}

export function buildFreehandInteractionKey(sessionId: string, salt: string): string {
  return [
    'freehand-session',
    createHash('sha256').update(sessionId).digest('hex').slice(0, 12),
    createHash('sha256').update(salt).digest('hex').slice(0, 12)
  ].join('-')
}

export function normalizeFreehandEpochMs(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value > 0 && value < 1e12 ? value * 1000 : value
  }
  if (typeof value === 'string' && value.trim().length > 0) {
    const numeric = Number(value)
    if (Number.isFinite(numeric)) {
      return numeric > 0 && numeric < 1e12 ? numeric * 1000 : numeric
    }
    const parsed = Date.parse(value)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

function timestampsCompatible(a: number | null, b: number | null): boolean {
  return a === null || b === null || Math.abs(a - b) <= FREEHAND_PROMPT_RECONCILE_WINDOW_MS
}

export function touchFreehandPromptAnchor(sessionDir: string, sessionId: string): void {
  const existing = sessionPromptAnchorCache.get(sessionDir)
  if (existing && existing.sessionId === sessionId) {
    setBoundedMapEntry(sessionPromptAnchorCache, sessionDir, existing)
  }
}

export function reconcileFreehandMessagesPrompt(
  sessionDir: string,
  sessionId: string,
  msg: MessagesPromptRecord,
  journalUser: JournalPromptRecord | null
): FreehandUserPromptEvidence {
  const cached = sessionPromptAnchorCache.get(sessionDir)
  const anchor = cached && cached.sessionId === sessionId ? cached : undefined
  const isDifferentMessagesTurn = Boolean(
    anchor && anchor.rawMessagesKey !== null && anchor.rawMessagesKey !== msg.rawKey
  )
  const previousJournalOffset = !anchor
    ? null
    : isDifferentMessagesTurn && anchor.journalOffset !== null
      ? Math.max(anchor.journalOffset, anchor.previousJournalOffset ?? -1)
      : anchor.previousJournalOffset
  const journalClaimedByEarlierTurn = Boolean(
    journalUser && previousJournalOffset !== null && journalUser.byteOffset <= previousJournalOffset
  )
  const matchesJournal = Boolean(
    journalUser &&
    journalUser.text === msg.text &&
    timestampsCompatible(msg.timestampMs, journalUser.timestampMs) &&
    !journalClaimedByEarlierTurn
  )
  let interactionKey: string
  let boundJournalOffset: number | null
  if (matchesJournal && journalUser) {
    interactionKey =
      anchor &&
      anchor.text === msg.text &&
      (anchor.journalOffset === journalUser.byteOffset ||
        (anchor.journalOffset === null && anchor.rawMessagesKey === msg.rawKey))
        ? anchor.interactionKey
        : journalUser.interactionKey
    boundJournalOffset = journalUser.byteOffset
  } else if (
    anchor &&
    anchor.rawMessagesKey === null &&
    anchor.journalOffset !== null &&
    anchor.text === msg.text &&
    timestampsCompatible(anchor.timestampMs, msg.timestampMs)
  ) {
    interactionKey = anchor.interactionKey
    boundJournalOffset = anchor.journalOffset
  } else {
    interactionKey =
      anchor && anchor.rawMessagesKey === msg.rawKey ? anchor.interactionKey : msg.interactionKey
    boundJournalOffset = null
  }
  setBoundedMapEntry(sessionPromptAnchorCache, sessionDir, {
    sessionId,
    text: msg.text,
    timestampMs: msg.timestampMs,
    rawMessagesKey: msg.rawKey,
    journalOffset: boundJournalOffset,
    previousJournalOffset,
    interactionKey
  })
  return { text: msg.text, interactionKey }
}

export function reconcileFreehandJournalPrompt(
  sessionDir: string,
  sessionId: string,
  journalUser: JournalPromptRecord
): FreehandUserPromptEvidence {
  const cached = sessionPromptAnchorCache.get(sessionDir)
  const anchor = cached && cached.sessionId === sessionId ? cached : undefined
  if (
    anchor &&
    anchor.journalOffset === null &&
    anchor.previousJournalOffset !== null &&
    journalUser.byteOffset <= anchor.previousJournalOffset
  ) {
    // journal.jsonl still lags at a prior turn; keep the active turn unbound until journal catches up.
    setBoundedMapEntry(sessionPromptAnchorCache, sessionDir, anchor)
    return { text: anchor.text, interactionKey: anchor.interactionKey }
  }
  let interactionKey: string
  let rawMessagesKey: string | null
  let previousJournalOffset: number | null
  if (
    anchor &&
    anchor.journalOffset === journalUser.byteOffset &&
    anchor.text === journalUser.text
  ) {
    interactionKey = anchor.interactionKey
    rawMessagesKey = anchor.rawMessagesKey
    previousJournalOffset = anchor.previousJournalOffset
  } else if (
    anchor &&
    anchor.journalOffset === null &&
    anchor.text === journalUser.text &&
    timestampsCompatible(anchor.timestampMs, journalUser.timestampMs)
  ) {
    interactionKey = anchor.interactionKey
    rawMessagesKey = anchor.rawMessagesKey
    previousJournalOffset = anchor.previousJournalOffset
  } else {
    interactionKey = journalUser.interactionKey
    rawMessagesKey = null
    previousJournalOffset =
      anchor && anchor.journalOffset !== null && anchor.journalOffset < journalUser.byteOffset
        ? Math.max(anchor.journalOffset, anchor.previousJournalOffset ?? -1)
        : (anchor?.previousJournalOffset ?? null)
  }
  setBoundedMapEntry(sessionPromptAnchorCache, sessionDir, {
    sessionId,
    text: journalUser.text,
    timestampMs: journalUser.timestampMs,
    rawMessagesKey,
    journalOffset: journalUser.byteOffset,
    previousJournalOffset,
    interactionKey
  })
  return { text: journalUser.text, interactionKey }
}
