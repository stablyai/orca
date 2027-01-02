import { open, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { AgentSessionPromptSuggestion } from '#shared/agent-session/agent-session-wire'
import { readNodeFileWithinLimit } from '#shared/file-content/node-bounded-file-reader'
import { isPlainRecord } from '#shared/validation/plain-record'
import type { SqlAgentSessionJournal } from '../../../agent-session-journal/store/journal-sql-store'
import { readPromptSuggestionText } from './agent-session-prompt-suggestion-text'

export type SuggestionJournal = Pick<SqlAgentSessionJournal, 'identity' | 'cursor'>
export type SavedSuggestion = {
  sessionId: string
  position: string
  suggestion: AgentSessionPromptSuggestion
}

// Only bridge the installer restart. Never append an unaccepted prediction to chat history.
const FILE = 'codex-prompt-suggestions-update.json'
const MAX_ENTRIES = 32
const MAX_BYTES = 256 * 1024
const MAX_AGE_MS = 15 * 60_000

export function suggestionPosition(journal: SuggestionJournal): string {
  const { hostId, workspaceId } = journal.identity
  const { epoch, sequence } = journal.cursor()
  return JSON.stringify([hostId, workspaceId, epoch, sequence])
}

export async function saveUpdateSuggestions(
  directory: string,
  suggestions: ReadonlyMap<string, AgentSessionPromptSuggestion>,
  readCodexJournal: (id: string) => SuggestionJournal | undefined
): Promise<void> {
  const entries: SavedSuggestion[] = []
  for (const [sessionId, suggestion] of suggestions) {
    const journal = readCodexJournal(sessionId)
    if (journal) {
      entries.push({ sessionId, position: suggestionPosition(journal), suggestion })
    }
  }
  if (!entries.length) {
    return
  }
  const data = JSON.stringify({ savedAt: Date.now(), entries: entries.slice(-MAX_ENTRIES) })
  if (Buffer.byteLength(data) > MAX_BYTES) {
    return
  }
  const file = join(directory, FILE)
  const handle = await open(file, 'wx', 0o600)
  try {
    await handle.writeFile(data).finally(() => handle.close())
  } catch {
    await rm(file, { force: true }).catch(() => {})
  }
}

export async function takeUpdateSuggestions(directory: string): Promise<SavedSuggestion[]> {
  const file = join(directory, FILE)
  try {
    const { buffer } = await readNodeFileWithinLimit(file, MAX_BYTES, { regularFileOnly: true })
    await rm(file)
    return parseSuggestions(buffer.toString('utf8'))
  } catch (error) {
    if (!isPlainRecord(error) || error.code !== 'ENOENT') {
      await rm(file, { force: true }).catch(() => {})
    }
    return []
  }
}

function parseSuggestions(raw: string): SavedSuggestion[] {
  const data: unknown = JSON.parse(raw)
  if (!isPlainRecord(data) || typeof data.savedAt !== 'number' || !Array.isArray(data.entries)) {
    return []
  }
  const age = Date.now() - data.savedAt
  if (age < 0 || age > MAX_AGE_MS || data.entries.length > MAX_ENTRIES) {
    return []
  }
  const restored: SavedSuggestion[] = []
  for (const entry of data.entries) {
    if (!isPlainRecord(entry) || !isPlainRecord(entry.suggestion)) {
      continue
    }
    const { sessionId, position, suggestion } = entry
    const { id } = suggestion
    const text = readPromptSuggestionText(suggestion.text)
    if (
      typeof sessionId === 'string' &&
      typeof position === 'string' &&
      typeof id === 'string' &&
      text
    ) {
      restored.push({ sessionId, position, suggestion: { id, text } })
    }
  }
  return restored
}
