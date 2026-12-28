import { useEffect, useState } from 'react'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { persistMirrored, subscribeMirroredKey } from '../../storage/mirrored-storage-keys'
import { PAGE_STORAGE_MAX_VALUE_CHARS } from '../../mobile-web-shell/page-storage/page-storage-keys'

const TERMINAL_INPUT_HISTORY_STORAGE_KEY = 'orca:terminal-input-history'
const HISTORY_LIMIT = 50
// The page store refuses a longer value, which would stop History saving; one long message may not crowd out the rest.
const MAX_ENTRY_CHARS = PAGE_STORAGE_MAX_VALUE_CHARS / 4

export type TerminalInputHistorySource = 'dictation' | 'chat'

export type TerminalInputHistoryEntry = {
  id: string
  text: string
  source: TerminalInputHistorySource
  at: number
}

function isEntry(value: unknown): value is TerminalInputHistoryEntry {
  return (
    typeof value === 'object' &&
    value !== null &&
    'id' in value &&
    typeof value.id === 'string' &&
    'text' in value &&
    typeof value.text === 'string' &&
    'source' in value &&
    (value.source === 'dictation' || value.source === 'chat') &&
    'at' in value &&
    typeof value.at === 'number'
  )
}

function parseStoredHistory(raw: string | null): TerminalInputHistoryEntry[] {
  try {
    const parsed: unknown = JSON.parse(raw ?? '[]')
    return Array.isArray(parsed) ? parsed.filter(isEntry).slice(0, HISTORY_LIMIT) : []
  } catch {
    return []
  }
}

export function loadTerminalInputHistory(): Promise<TerminalInputHistoryEntry[]> {
  return AsyncStorage.getItem(TERMINAL_INPUT_HISTORY_STORAGE_KEY).then(parseStoredHistory, () => [])
}

export function subscribeTerminalInputHistory(
  listener: (entries: TerminalInputHistoryEntry[]) => void
): () => void {
  return subscribeMirroredKey(TERMINAL_INPUT_HISTORY_STORAGE_KEY, (raw) =>
    listener(parseStoredHistory(raw))
  )
}

// Oldest entries go first until the list fits what the page may store.
function serializeWithinPageLimit(entries: TerminalInputHistoryEntry[]): string {
  let kept = entries.slice(0, HISTORY_LIMIT)
  let raw = JSON.stringify(kept)
  while (raw.length > PAGE_STORAGE_MAX_VALUE_CHARS && kept.length > 0) {
    kept = kept.slice(0, -1)
    raw = JSON.stringify(kept)
  }
  return raw
}

// Serialize writes so a record racing a delete reads the last accepted list.
let historyWriteTurn: Promise<unknown> = Promise.resolve()

function updateStoredHistory(
  change: (entries: TerminalInputHistoryEntry[]) => TerminalInputHistoryEntry[]
): Promise<void> {
  const run = historyWriteTurn.then(async () => {
    const current = parseStoredHistory(
      await AsyncStorage.getItem(TERMINAL_INPUT_HISTORY_STORAGE_KEY)
    )
    await persistMirrored(
      TERMINAL_INPUT_HISTORY_STORAGE_KEY,
      serializeWithinPageLimit(change(current))
    )
  })
  historyWriteTurn = run.catch(() => {})
  return run
}

/** Newest first; the same text again moves to the top. History is a convenience, so failures are dropped. */
export function recordTerminalInputHistory(text: string, source: TerminalInputHistorySource): void {
  if (text.trim().length === 0) {
    return
  }
  const entry: TerminalInputHistoryEntry = {
    id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    text,
    source,
    at: Date.now()
  }
  // Measured as stored: escapes can grow a control character to six.
  if (JSON.stringify(entry).length > MAX_ENTRY_CHARS) {
    return
  }
  void updateStoredHistory((entries) =>
    [entry, ...entries.filter((existing) => existing.text !== text)].slice(0, HISTORY_LIMIT)
  ).catch(() => {})
}

export function removeTerminalInputHistoryEntry(id: string): Promise<void> {
  return updateStoredHistory((entries) => entries.filter((entry) => entry.id !== id))
}

export function clearTerminalInputHistory(): Promise<void> {
  return updateStoredHistory(() => [])
}

/** The saved history, kept current with every accepted write. */
export function useTerminalInputHistory(): TerminalInputHistoryEntry[] {
  const [entries, setEntries] = useState<TerminalInputHistoryEntry[]>([])
  useEffect(() => {
    let written = false
    const unsubscribe = subscribeTerminalInputHistory((next) => {
      written = true
      setEntries(next)
    })
    void loadTerminalInputHistory().then((loaded) => {
      // A write that landed during the read is newer than it.
      if (!written) {
        setEntries(loaded)
      }
    })
    return unsubscribe
  }, [])
  return entries
}
