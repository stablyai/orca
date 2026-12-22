// Journal unconfirmed drafts synchronously on unload; journal returned additions immediately because crashes skip unload and their source is deleted.

import {
  parsePaneTransfer,
  paneTransferToJournal,
  replayClearedPaneDrafts,
  restorePaneTransfer,
  type PaneTransfer
} from './native-chat-pane-draft-journal'
import { rebasePaneDraft } from './native-chat-pane-draft-rebase'
import { replayedPaneEdits } from './native-chat-pane-draft-edits'
import type { UnconfirmedDraftChange } from './native-chat-composer-draft-memory'
import {
  withNativeChatComposerDraftAddition,
  type NativeChatComposerDraftAddition
} from './native-chat-composer-draft-addition'
import {
  parseStoredNativeChatComposerDraft,
  type StoredNativeChatComposerDraft
} from './native-chat-composer-draft-storage'

const JOURNAL_KEY = 'orca:nativeChatComposerDraftJournal:v1'
// Cap whole drafts and additions separately to protect localStorage quota; always retain tiny removal entries to prevent sent drafts returning.
export const MAX_JOURNAL_CHARS = 256_000
export const MAX_JOURNAL_ADDITIONS_CHARS = 800_000

// Replay only earlier runs’ entries; this run already holds its own changes in memory.
const THIS_RUN = `${Date.now()}-${Math.random()}`

type EntryBase = { readonly scopeKey: string; readonly at: number; readonly run?: string }
type DraftEntry = EntryBase & {
  readonly draft: StoredNativeChatComposerDraft | null
  transfer?: PaneTransfer
}
type AdditionEntry = EntryBase & { readonly addition: NativeChatComposerDraftAddition }
type JournalEntry = DraftEntry | AdditionEntry

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isAddition(entry: JournalEntry): entry is AdditionEntry {
  return 'addition' in entry
}

function parseEntry(entry: unknown): JournalEntry[] {
  if (!isRecord(entry)) {
    return []
  }
  const { draft, at, addition } = entry
  const scopeKey = entry.paneScopeKey ?? entry.scopeKey
  if (typeof scopeKey !== 'string' || typeof at !== 'number') {
    return []
  }
  const run = typeof entry.run === 'string' ? entry.run : undefined
  if (!isRecord(addition)) {
    const parsed = parseStoredNativeChatComposerDraft(draft)
    const transfer = parsePaneTransfer(scopeKey, entry.transfer)
    if ('paneScopeKey' in entry && (!transfer || (!parsed && draft !== null))) {
      return []
    }
    return [{ scopeKey, draft: parsed, at, run, transfer }]
  }
  const parsed = parseStoredNativeChatComposerDraft({
    text: typeof addition.text === 'string' ? addition.text : '',
    document: addition.document,
    skillOrigin: addition.skillOrigin,
    pastedTextFiles: addition.pastedTextFiles,
    images: Array.isArray(addition.images) ? addition.images : [],
    savedAt: at
  })
  return parsed
    ? [
        {
          scopeKey,
          at,
          run,
          addition: {
            text: parsed.text,
            images: parsed.images,
            document: parsed.document,
            ...(parsed.skillOrigin ? { skillOrigin: parsed.skillOrigin } : {}),
            pastedTextFiles: parsed.pastedTextFiles,
            ...(addition.fromUser === true ? { fromUser: true } : {}),
            ...(typeof addition.before === 'string' ? { before: addition.before } : {}),
            ...(Array.isArray(addition.fills)
              ? { fills: addition.fills.filter((id) => typeof id === 'string') }
              : {})
          }
        }
      ]
    : []
}

function readEntries(): JournalEntry[] {
  try {
    const raw = localStorage.getItem(JOURNAL_KEY)
    const entries: unknown = raw === null ? [] : JSON.parse(raw)
    return Array.isArray(entries) ? entries.flatMap(parseEntry) : []
  } catch {
    return []
  }
}

// Earlier renderers skip unknown addresses instead of overwriting a draft with a move snapshot.
function storedEntry(entry: JournalEntry) {
  if (isAddition(entry) || !entry.transfer) {
    return entry
  }
  const { scopeKey, ...rest } = entry
  return { ...rest, paneScopeKey: scopeKey }
}

function writeEntries(entries: readonly JournalEntry[]): boolean {
  try {
    if (entries.length === 0) {
      localStorage.removeItem(JOURNAL_KEY)
    } else {
      localStorage.setItem(JOURNAL_KEY, JSON.stringify(entries.map(storedEntry)))
    }
    return true
  } catch {
    // A full localStorage loses only what storage itself had not yet confirmed.
    return false
  }
}

export type NativeChatComposerDraftJournalSnapshot = readonly JournalEntry[]

/** Snapshot before reading storage so later live-window writes cannot be overwritten by replay. */
export function snapshotNativeChatComposerDraftJournal(): NativeChatComposerDraftJournalSnapshot {
  return readEntries().filter((entry) => entry.run !== THIS_RUN)
}

/** Replay newer drafts and additions once, return changed drafts for persistence, and discard entries older than storage. */
export function replayNativeChatComposerDraftJournal(
  drafts: Map<string, StoredNativeChatComposerDraft | null>,
  entries: NativeChatComposerDraftJournalSnapshot
): Set<string> {
  const changed = new Set<string>()
  const removedAt = new Map<string, number>()
  for (const entry of entries) {
    if (isAddition(entry)) {
      continue
    }
    // An interrupted move may still be at its original address. The layout will move that record once.
    const { transfer } = entry
    const shown =
      transfer && restorePaneTransfer(entry.scopeKey, entry.at, transfer, drafts, changed)
    if (transfer && !shown) {
      pruneNativeChatComposerDraftJournal(entry.scopeKey, entry.at)
      continue
    }
    if (transfer && !entry.draft) {
      replayClearedPaneDrafts(transfer, entry.scopeKey, entry.at, drafts, changed, removedAt)
      continue
    }
    const scope = transfer?.from.find((key) => drafts.get(key)) ?? entry.scopeKey
    const stored = drafts.get(scope)
    if ((removedAt.get(scope) ?? -Infinity) >= entry.at) {
      continue
    }
    if (
      stored &&
      ((scope === entry.scopeKey && stored.savedAt > entry.at) ||
        (entry.draft && stored.savedAt === entry.at))
    ) {
      pruneNativeChatComposerDraftJournal(entry.scopeKey, entry.at)
      continue
    }
    const draft = shown ? rebasePaneDraft(shown, entry.draft, stored ?? null) : entry.draft
    if (transfer && !replayedPaneEdits.has(scope)) {
      replayedPaneEdits.set(scope, { before: stored ?? null, at: entry.at })
    }
    drafts.set(scope, transfer && draft ? { ...draft, savedAt: entry.at } : draft)
    if (!draft) {
      removedAt.set(scope, entry.at)
    }
    changed.add(scope)
  }
  const additions = entries.filter(isAddition).sort((left, right) => left.at - right.at)
  for (const { scopeKey, at, addition } of additions) {
    const base = drafts.get(scopeKey) ?? null
    if ((base?.savedAt ?? removedAt.get(scopeKey) ?? 0) >= at) {
      pruneNativeChatComposerDraftJournal(scopeKey, at)
      continue
    }
    const from = base ?? { text: '', images: [], savedAt: 0 }
    const next = withNativeChatComposerDraftAddition(from, addition)
    drafts.set(scopeKey, {
      ...from,
      ...next,
      savedAt: at
    })
    changed.add(scopeKey)
  }
  return changed
}

/** Preserve other windows’ entries and journal unconfirmed changes within the whole-draft cap; omitted writes still go to storage. */
export function journalNativeChatComposerDraftChanges(
  changes: ReadonlyMap<string, UnconfirmedDraftChange>
): void {
  if (changes.size === 0) {
    return
  }
  // A move checkpoint suffices for an unchanged saved draft. Replaying a copy could undo a clear.
  const edits = new Map<string, DraftEntry>()
  const submitted = new Map<string, number>()
  for (const [scopeKey, change] of changes) {
    const { draft, at } = change
    if (replayedPaneEdits.get(scopeKey)?.at === at) {
      continue
    }
    const transfer = paneTransferToJournal(scopeKey, change, submitted)
    if (transfer !== 'unchanged') {
      edits.set(scopeKey, { scopeKey, draft, at, run: THIS_RUN, transfer })
    }
  }
  for (const [scope, at] of submitted) {
    if (edits.get(scope)?.at === at) {
      edits.delete(scope)
    }
  }
  if (!edits.size && !submitted.size) {
    return
  }
  const held = readEntries()
  const kept = held.filter((entry) => {
    if (entry.run === THIS_RUN && entry.at <= (submitted.get(entry.scopeKey) ?? -Infinity)) {
      return false
    }
    return isAddition(entry) || entry.at > (edits.get(entry.scopeKey)?.at ?? -Infinity)
  })
  let used = JSON.stringify(kept.filter((entry) => !isAddition(entry))).length
  const added: JournalEntry[] = []
  const transferred = new Map<string, DraftEntry>()
  const bySize = [...edits.values()]
    .map((entry) => ({ entry, size: JSON.stringify(storedEntry(entry)).length + 1 }))
    .sort((left, right) => left.size - right.size)
  for (const { entry, size } of bySize) {
    if (used + size <= MAX_JOURNAL_CHARS) {
      used += size
    } else if (entry.draft) {
      continue
    } else if (entry.transfer) {
      entry.transfer.shown = { text: '', images: [], savedAt: entry.at }
    }
    added.push(entry)
    if (entry.transfer) {
      for (const scope of [entry.scopeKey, ...entry.transfer.from]) {
        if ((transferred.get(scope)?.at ?? -Infinity) < entry.at) {
          transferred.set(scope, entry)
        }
      }
    }
  }
  if (added.length > 0 || (!edits.size && held.length !== kept.length)) {
    const entries = [...kept, ...added].filter((entry) => {
      // An earlier hide may have journaled this input at an intermediate address.
      const moved = transferred.get(entry.scopeKey)
      return !(entry.run === THIS_RUN && moved && moved !== entry && entry.at <= moved.at)
    })
    writeEntries(entries)
  }
}

/** Journal additions immediately; false means they need storage confirmation before their source can be deleted. */
export function journalNativeChatComposerDraftAddition(
  scopeKey: string,
  addition: NativeChatComposerDraftAddition,
  at: number
): boolean {
  const entries: JournalEntry[] = [...readEntries(), { scopeKey, at, run: THIS_RUN, addition }]
  const additions = JSON.stringify(entries.filter(isAddition)).length
  return additions <= MAX_JOURNAL_ADDITIONS_CHARS && writeEntries(entries)
}

/** Any window’s newer confirmed write prunes older entries so replay cannot resurrect sent or replaced drafts. */
export function pruneNativeChatComposerDraftJournal(scopeKey: string, confirmedAt: number): void {
  try {
    if (localStorage.getItem(JOURNAL_KEY) === null) {
      return
    }
  } catch {
    return
  }
  const entries = readEntries()
  const kept = entries.filter(
    (entry) =>
      entry.at > confirmedAt ||
      (entry.scopeKey !== scopeKey &&
        (isAddition(entry) || !entry.transfer?.from.includes(scopeKey)))
  )
  if (kept.length !== entries.length) {
    writeEntries(kept)
  }
}
