// Journal unconfirmed drafts synchronously on unload; journal returned additions immediately because crashes skip unload and their source is deleted.

import {
  compactPaneTransfer,
  parsePaneTransfer,
  type PaneTransfer
} from './native-chat-pane-draft-revisions'
import { paneTransferToJournal, replayPaneTransfer } from './native-chat-pane-draft-journal'
import { replayedPaneEdits } from './native-chat-pane-draft-edits'
import type { UnconfirmedDraftChange } from './native-chat-composer-draft-memory'
import * as launches from './native-chat-launch-draft-checkpoint'
import {
  additionMetadata,
  hasReturnedDraftPrefix,
  parseLaunchAddition,
  withIndependentNativeChatComposerDraft,
  withNativeChatComposerDraftAddition,
  type NativeChatComposerDraftAddition
} from './native-chat-composer-draft-addition'
import {
  parseStoredNativeChatComposerDraft,
  type NativeChatComposerDraftOwner,
  type StoredNativeChatComposerDraft
} from './native-chat-composer-draft-storage'
import {
  JOURNAL_KEY,
  PANE_JOURNAL_KEY,
  readPaneJournal,
  writeDraftJournal
} from './native-chat-pane-draft-quota'
import { isPlainRecord } from '../../../../../shared/validation/plain-record'

// Cap whole drafts and additions separately to protect localStorage quota; always retain removals including the text a transfer cleared to prevent sent drafts returning.
export const MAX_JOURNAL_CHARS = 256_000
export const MAX_JOURNAL_ADDITIONS_CHARS = 800_000

// Replay only earlier runs’ entries; this run already holds its own changes in memory.
const THIS_RUN = `${Date.now()}-${Math.random()}`

type EntryBase = { readonly scopeKey: string; readonly at: number; readonly run?: string }
type DraftEntry = EntryBase & {
  readonly receipt?: unknown
  readonly draft: StoredNativeChatComposerDraft | null
  readonly transfer?: PaneTransfer
}
type AdditionEntry = EntryBase & {
  readonly addition: NativeChatComposerDraftAddition
  readonly priorCopies?: number
  readonly destinationOwner?: NativeChatComposerDraftOwner
}
type JournalEntry = DraftEntry | AdditionEntry

function isAddition(entry: JournalEntry): entry is AdditionEntry {
  return 'addition' in entry
}

function isOrdinary(entry: JournalEntry): boolean {
  return isAddition(entry) || !entry.transfer
}

function draftCost(entry: JournalEntry): number {
  if (isAddition(entry) || (entry.transfer && !entry.draft)) {
    return 0
  }
  // Charge the input once. Predecessor snapshots have their own budget.
  return JSON.stringify({ ...entry, transfer: undefined }).length + 1
}

function parseEntry(entry: unknown, pane: boolean): JournalEntry[] {
  if (!isPlainRecord(entry) || entry.legacyLaunchRemoval === true) {
    return []
  }
  const { scopeKey, draft, at, addition, receipt } = entry
  if (typeof scopeKey !== 'string' || typeof at !== 'number') {
    return []
  }
  const run = typeof entry.run === 'string' ? entry.run : undefined
  if (pane || !isPlainRecord(addition)) {
    const parsed = parseStoredNativeChatComposerDraft(draft)
    const transfer = pane ? parsePaneTransfer(scopeKey, entry.transfer) : undefined
    if (pane && (!transfer || (!parsed && draft !== null))) {
      return []
    }
    return [{ scopeKey, draft: parsed, at, run, transfer, receipt }]
  }
  const parsed = parseStoredNativeChatComposerDraft({
    ...addition,
    // Older moves journaled the source workspace in addition.owner.
    owner: entry.destinationOwner,
    text: typeof addition.text === 'string' ? addition.text : '',
    images: Array.isArray(addition.images) ? addition.images : [],
    savedAt: at
  })
  return parsed
    ? [
        {
          scopeKey,
          at,
          run,
          priorCopies: typeof entry.priorCopies === 'number' ? entry.priorCopies : undefined,
          destinationOwner: parsed.owner,
          addition: {
            ...parseLaunchAddition(addition),
            text: parsed.text,
            images: parsed.images,
            targetSelection: parsed.targetSelection,
            messageId: parsed.messageId,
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
    const entries: unknown =
      raw === null ? [] : key === PANE_JOURNAL_KEY ? readPaneJournal(raw) : JSON.parse(raw)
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

export type NativeChatComposerDraftJournalSnapshot = readonly JournalEntry[]

/** Snapshot before reading storage so later live-window writes cannot be overwritten by replay. */
export function snapshotNativeChatComposerDraftJournal(includeCurrent = false) {
  return includeCurrent ? allEntries() : allEntries().filter((entry) => entry.run !== THIS_RUN)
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
    launches.replayLaunchReceipt(scope, entry.receipt)
    if (!draft) {
      removedAt.set(scope, entry.at)
    }
    changed.add(scope)
  }
  const additions = entries.filter(isAddition).sort((left, right) => left.at - right.at)
  for (const { scopeKey, at, addition, priorCopies, destinationOwner } of additions) {
    // Launch additions replay with their source and receipt in one transaction, once the chat exists.
    if (addition.launchSource) {
      continue
    }
    const base = drafts.get(scopeKey) ?? null
    if ((base?.savedAt ?? removedAt.get(scopeKey) ?? 0) >= at) {
      pruneNativeChatComposerDraftJournal(scopeKey, at)
      continue
    }
    const from = base ?? { text: '', images: [], savedAt: 0 }
    const next = {
      ...recoverAddition(from, addition, priorCopies),
      ...additionMetadata(from, addition)
    }
    drafts.set(scopeKey, { ...from, ...next, owner: from.owner ?? destinationOwner, savedAt: at })
    changed.add(scopeKey)
  }
  return changed
}

function trailingCopies(text: string, returned = ''): number {
  const message = returned.trimEnd()
  let copies = 0
  let end = text.trimEnd().length
  while (message && text.endsWith(message, end)) {
    end -= message.length
    if (end && !text.endsWith('\n\n', end)) {
      break
    }
    copies++
    end -= 2
  }
  return copies
}

function recoverAddition(
  draft: StoredNativeChatComposerDraft,
  addition: NativeChatComposerDraftAddition,
  priorCopies?: number
) {
  // A failed write can leave the expected number of copies on disk already.
  if (priorCopies && trailingCopies(draft.text, addition.text) <= priorCopies) {
    return withIndependentNativeChatComposerDraft(draft, addition)
  }
  if (priorCopies !== undefined && draft.images.length && addition.images?.length) {
    const held = new Set(draft.images.map(({ id }) => id))
    const images = addition.images.filter(({ id }) => !held.has(id))
    // A saved photo may precede the rest of the submission or survive later typing.
    if (images.length < addition.images.length) {
      const present = hasReturnedDraftPrefix(draft, addition)
      return withNativeChatComposerDraftAddition(
        draft,
        present ? { images } : { ...addition, images }
      )
    }
  }
  return withNativeChatComposerDraftAddition(draft, addition)
}

function selectCheckpoints(held: JournalEntry[], edits: DraftEntry[]): JournalEntry[] | undefined {
  const scopes = Map.groupBy([...held, ...edits], (entry) => entry.scopeKey)
  const kept = new Set(held)
  const moved = new Map<string, number>()
  let used = { ordinary: 2, pane: 2 }
  const bucket = (item: JournalEntry) => (isOrdinary(item) ? 'ordinary' : 'pane')
  let changed = false
  for (const entry of held) {
    used[bucket(entry)] += draftCost(entry)
  }
  const bySize = edits
    .map((entry) => ({ entry, size: draftCost(entry) }))
    .sort((left, right) => left.size - right.size)
  for (const { entry, size } of bySize) {
    if ((moved.get(entry.scopeKey) ?? -Infinity) >= entry.at) {
      continue
    }
    // Credit an earlier checkpoint at either address only if this replacement fits.
    const addresses = [entry.scopeKey, ...(entry.transfer?.from ?? [])]
    const replaced = addresses
      .flatMap((scope) => scopes.get(scope) ?? [])
      .filter(
        (old) =>
          kept.has(old) &&
          old.at <= entry.at &&
          (entry.transfer
            ? old.run === THIS_RUN
            : !isAddition(old) && (!old.transfer || old.run === THIS_RUN))
      )
    const remaining = { ...used }
    for (const old of replaced) {
      remaining[bucket(old)] -= draftCost(old)
    }
    remaining[bucket(entry)] += size
    if (entry.draft && remaining[bucket(entry)] > MAX_JOURNAL_CHARS) {
      continue
    }
    used = remaining
    changed = true
    for (const old of replaced) {
      kept.delete(old)
    }
    kept.add(entry)
    if (entry.transfer) {
      for (const scope of addresses) {
        moved.set(scope, Math.max(moved.get(scope) ?? -Infinity, entry.at))
      }
    }
  }
  return changed ? [...kept] : undefined
}

/** Preserve other windows’ entries and journal unconfirmed changes within the whole-draft cap. */
export function journalNativeChatComposerDraftChanges(
  changes: ReadonlyMap<string, UnconfirmedDraftChange>
): boolean {
  const edits: DraftEntry[] = []
  for (const [scopeKey, change] of changes) {
    const { draft, at } = change
    if (replayedPaneEdits.get(scopeKey)?.at === at) {
      continue
    }
    // A move checkpoint suffices for an unchanged saved draft. Replaying a copy could undo a clear.
    const transfer = paneTransferToJournal(scopeKey, change, MAX_JOURNAL_CHARS)
    if (transfer !== 'unchanged') {
      const receipt = launches.pendingLaunchReceipts.get(scopeKey)
      edits.push({ scopeKey, draft, at, run: THIS_RUN, transfer, receipt })
    }
  }
  if (!edits.length) {
    return false
  }
  const held = allEntries()
  const entries = selectCheckpoints(held, edits)
  if (!entries) {
    return false
  }
  // Reserve space for independent edits before a transfer can consume the remaining storage.
  const plain = edits.filter(isOrdinary)
  if (plain.length && plain.length < edits.length) {
    const pending = selectCheckpoints(held, plain)
    if (pending) {
      writeDraftJournal(JOURNAL_KEY, pending.filter(isOrdinary))
    }
  }
  const transfers = entries.filter((entry) => !isOrdinary(entry))
  const previous = held.filter((entry) => !isOrdinary(entry))
  const unchanged =
    transfers.length === previous.length && transfers.every((item, i) => item === previous[i])
  const compact = (entry: JournalEntry) =>
    !isAddition(entry) && entry.draft && entry.transfer && entry.run === THIS_RUN
      ? { ...entry, transfer: compactPaneTransfer(entry.transfer) }
      : entry
  // A failed transfer checkpoint cannot replace ordinary writes at either address.
  if (
    unchanged ||
    writeDraftJournal(PANE_JOURNAL_KEY, transfers, () => transfers.map(compact)) ||
    plain.length === edits.length
  ) {
    const ordinary = entries.filter(isOrdinary)
    // Skip rewriting the ordinary journal when a pane-only change kept every entry.
    return (
      (!plain.length && ordinary.length === held.length - previous.length) ||
      writeDraftJournal(JOURNAL_KEY, ordinary)
    )
  }
  return false
}

/** Journal additions immediately; false means they need storage confirmation before their source can be deleted. */
export function journalNativeChatComposerDraftAddition(
  scopeKey: string,
  addition: NativeChatComposerDraftAddition,
  at: number,
  before?: string,
  destinationOwner?: NativeChatComposerDraftOwner
): boolean {
  const entries = readEntries(JOURNAL_KEY)
  const copies = before === undefined ? undefined : trailingCopies(before, addition.text)
  const priorCopies = copies || addition.images?.length ? copies : undefined
  entries.push({ scopeKey, at, run: THIS_RUN, addition, priorCopies, destinationOwner })
  // Recovery metadata must not displace a returned message at the input limit.
  const additions = entries
    .filter(isAddition)
    .map((entry) => ({ ...entry, priorCopies: undefined, destinationOwner: undefined }))
  if (JSON.stringify(additions).length > MAX_JOURNAL_ADDITIONS_CHARS) {
    return false
  }
  return writeDraftJournal(JOURNAL_KEY, entries)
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
      const transfer = isAddition(entry) ? undefined : entry.transfer
      const id = isAddition(entry) ? entry.addition.transferId : transfer?.id
      if (id) {
        if (transferIds?.includes(id)) {
          return [...replayedPaneEdits.values()].some((edit) => edit.steps.has(id))
        }
        if (entry.run !== THIS_RUN) {
          return true
        }
        if (transfer?.from.includes(scopeKey) && entry.at <= confirmedAt) {
          return false
        }
      }
      return entry.scopeKey !== scopeKey || entry.at > confirmedAt
    })
    if (kept.length !== entries.length) {
      writeDraftJournal(key, kept)
    }
  }
}
