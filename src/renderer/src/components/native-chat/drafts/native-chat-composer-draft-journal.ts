// Journal unconfirmed drafts synchronously on unload; journal returned additions immediately because crashes skip unload and their source is deleted.

import {
  parsePaneTransfer,
  paneTransferToJournal,
  replayPaneTransfer,
  type PaneTransfer
} from './native-chat-pane-draft-journal'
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

// Older renderers rewrite the ordinary journal and drop entries they cannot read.
const PANE_JOURNAL_KEY = 'orca:nativeChatPaneDraftJournal:v1'
const JOURNAL_KEY = 'orca:nativeChatComposerDraftJournal:v1'
// Cap whole drafts and additions separately to protect localStorage quota; always retain removals including the text a transfer cleared to prevent sent drafts returning.
export const MAX_JOURNAL_CHARS = 256_000
export const MAX_JOURNAL_ADDITIONS_CHARS = 800_000

// Replay only earlier runs’ entries; this run already holds its own changes in memory.
const THIS_RUN = `${Date.now()}-${Math.random()}`

type EntryBase = { readonly scopeKey: string; readonly at: number; readonly run?: string }
type DraftEntry = EntryBase & {
  readonly draft: StoredNativeChatComposerDraft | null
  readonly transfer?: PaneTransfer
}
type AdditionEntry = EntryBase & { readonly addition: NativeChatComposerDraftAddition }
type JournalEntry = DraftEntry | AdditionEntry

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isAddition(entry: JournalEntry): entry is AdditionEntry {
  return 'addition' in entry
}

function draftCost(entry: DraftEntry): number {
  const size = JSON.stringify(entry).length + 1
  if (!entry.transfer || !entry.draft) {
    return size
  }
  // One transfer may need the input, the preview and both sides of two pending edits.
  const input = JSON.stringify({ ...entry, transfer: undefined }).length + 1
  return Math.max(input, Math.ceil(size / 6))
}

function parseEntry(entry: unknown, pane: boolean): JournalEntry[] {
  if (!isRecord(entry)) {
    return []
  }
  const { scopeKey, draft, at, addition } = entry
  if (typeof scopeKey !== 'string' || typeof at !== 'number') {
    return []
  }
  const run = typeof entry.run === 'string' ? entry.run : undefined
  if (pane || !isRecord(addition)) {
    const parsed = parseStoredNativeChatComposerDraft(draft)
    const transfer = pane ? parsePaneTransfer(scopeKey, entry.transfer) : undefined
    if (pane && (!transfer || (!parsed && draft !== null))) {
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

function readEntries(key: string): JournalEntry[] {
  try {
    const raw = localStorage.getItem(key)
    const entries: unknown = raw === null ? [] : JSON.parse(raw)
    return Array.isArray(entries)
      ? entries.flatMap((entry) => parseEntry(entry, key === PANE_JOURNAL_KEY))
      : []
  } catch {
    return []
  }
}

function allEntries(): JournalEntry[] {
  return [...readEntries(JOURNAL_KEY), ...readEntries(PANE_JOURNAL_KEY)]
}

function writeEntries(key: string, entries: readonly JournalEntry[]): boolean {
  try {
    if (entries.length === 0) {
      localStorage.removeItem(key)
    } else {
      localStorage.setItem(key, JSON.stringify(entries))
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
  return allEntries().filter((entry) => entry.run !== THIS_RUN)
}

/** Replay newer drafts and additions once, return changed drafts for persistence, and discard entries older than storage. */
export function replayNativeChatComposerDraftJournal(
  drafts: Map<string, StoredNativeChatComposerDraft | null>,
  entries: NativeChatComposerDraftJournalSnapshot,
  receipts: ReadonlyMap<string, number> = new Map()
): Set<string> {
  const changed = new Set<string>()
  const removedAt = new Map<string, number>()
  for (const entry of entries) {
    if (isAddition(entry)) {
      continue
    }
    const { scopeKey: scope, transfer, draft } = entry
    if (transfer) {
      if (!replayPaneTransfer(entry, transfer, drafts, changed, removedAt, receipts)) {
        pruneNativeChatComposerDraftJournal(scope, entry.at, [transfer.id])
      }
      continue
    }
    const stored = drafts.get(scope)
    if ((removedAt.get(scope) ?? -Infinity) >= entry.at) {
      continue
    }
    if (stored && (stored.savedAt > entry.at || (entry.draft && stored.savedAt === entry.at))) {
      pruneNativeChatComposerDraftJournal(entry.scopeKey, entry.at)
      continue
    }
    drafts.set(scope, draft)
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
  const held = allEntries()
  const kept = held.filter(
    (entry) => entry.run !== THIS_RUN || entry.at > (submitted.get(entry.scopeKey) ?? -Infinity)
  )
  const replaceable = (entry: JournalEntry) =>
    !isAddition(entry) &&
    (!entry.transfer || entry.run === THIS_RUN) &&
    entry.at <= (edits.get(entry.scopeKey)?.at ?? -Infinity)
  // Credit an old checkpoint's space only when its replacement fits.
  const space = new Map<string, number>()
  let used = 2
  for (const entry of kept) {
    if (isAddition(entry) || (entry.transfer && !entry.draft)) {
      continue
    }
    const size = draftCost(entry)
    used += size
    if (replaceable(entry)) {
      space.set(entry.scopeKey, (space.get(entry.scopeKey) ?? 0) + size)
    }
  }
  const added = new Map<string, DraftEntry>()
  const transferred = new Map<string, DraftEntry>()
  const bySize = [...edits.values()]
    .map((entry) => ({ entry, size: draftCost(entry) }))
    .sort((left, right) => left.size - right.size)
  for (const { entry, size } of bySize) {
    const remaining = used - (space.get(entry.scopeKey) ?? 0)
    if (entry.draft && remaining + size > MAX_JOURNAL_CHARS) {
      continue
    }
    used = remaining + (entry.transfer && !entry.draft ? 0 : size)
    added.set(entry.scopeKey, entry)
    if (entry.transfer) {
      for (const scope of [entry.scopeKey, ...entry.transfer.from]) {
        if ((transferred.get(scope)?.at ?? -Infinity) < entry.at) {
          transferred.set(scope, entry)
        }
      }
    }
  }
  if (added.size || (!edits.size && held.length !== kept.length)) {
    const earlier = kept.filter((entry) => !added.has(entry.scopeKey) || !replaceable(entry))
    const entries = [...earlier, ...added.values()].filter((entry) => {
      // An earlier hide may have journaled this input at an intermediate address.
      const moved = transferred.get(entry.scopeKey)
      return !(entry.run === THIS_RUN && moved && moved !== entry && entry.at <= moved.at)
    })
    const transfers = entries.filter((entry) => !isAddition(entry) && entry.transfer)
    const ordinary = entries.filter((entry) => isAddition(entry) || !entry.transfer)
    if (!writeEntries(PANE_JOURNAL_KEY, transfers)) {
      // A round trip can replace an ordinary checkpoint at the destination too.
      for (const entry of held) {
        if (
          transferred.has(entry.scopeKey) &&
          !ordinary.includes(entry) &&
          (isAddition(entry) || !entry.transfer)
        ) {
          ordinary.push(entry)
        }
      }
    }
    writeEntries(JOURNAL_KEY, ordinary)
  }
}

/** Journal additions immediately; false means they need storage confirmation before their source can be deleted. */
export function journalNativeChatComposerDraftAddition(
  scopeKey: string,
  addition: NativeChatComposerDraftAddition,
  at: number
): boolean {
  const entries: JournalEntry[] = [
    ...readEntries(JOURNAL_KEY),
    { scopeKey, at, run: THIS_RUN, addition }
  ]
  const additions = JSON.stringify(entries.filter(isAddition)).length
  return additions <= MAX_JOURNAL_ADDITIONS_CHARS && writeEntries(JOURNAL_KEY, entries)
}

/** A newer timestamp in another window does not acknowledge this window's move. */
export function pruneNativeChatComposerDraftJournal(
  scopeKey: string,
  confirmedAt: number,
  transferIds?: readonly string[]
): void {
  for (const key of [JOURNAL_KEY, PANE_JOURNAL_KEY]) {
    const entries = readEntries(key)
    const kept = entries.filter((entry) => {
      if (!isAddition(entry) && entry.transfer) {
        const { id } = entry.transfer
        if (transferIds?.includes(id)) {
          return [...replayedPaneEdits.values()].some((edit) => edit.steps.has(id))
        }
        if (entry.run !== THIS_RUN) {
          return true
        }
        if (entry.transfer.from.includes(scopeKey) && entry.at <= confirmedAt) {
          return false
        }
      }
      return entry.scopeKey !== scopeKey || entry.at > confirmedAt
    })
    if (kept.length !== entries.length) {
      writeEntries(key, kept)
    }
  }
}
