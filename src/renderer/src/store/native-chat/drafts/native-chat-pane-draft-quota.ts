import { deflateSync, inflateSync, strFromU8, strToU8 } from 'fflate'
import { isPlainRecord } from '#shared/validation/plain-record'
import type { NativeChatComposerDraftJournalSnapshot } from './native-chat-composer-draft-journal'

export const JOURNAL_KEY = 'orca:nativeChatComposerDraftJournal:v1'
// Older renderers rewrite the ordinary journal and drop entries they cannot read.
export const PANE_JOURNAL_KEY = 'orca:nativeChatPaneDraftJournal:v1'
// Bound synchronous work on unload and the output allocated to read an untrusted checkpoint.
const MAX_BYTES = 8 * 1024 * 1024

export function readPaneJournal(raw: string): unknown {
  const value: unknown = JSON.parse(raw)
  if (Array.isArray(value)) {
    return value
  }
  if (!value || typeof value !== 'object' || !('bytes' in value) || !('data' in value)) {
    return []
  }
  const { bytes, data } = value
  if (
    typeof bytes !== 'number' ||
    !Number.isSafeInteger(bytes) ||
    bytes <= 0 ||
    bytes > MAX_BYTES ||
    typeof data !== 'string' ||
    data.length > MAX_BYTES
  ) {
    return []
  }
  const packed = strToU8(atob(data), true)
  const result = inflateSync(packed, { out: new Uint8Array(bytes + 1) })
  return result.length === bytes ? JSON.parse(strFromU8(result)) : []
}

function packPaneJournal(raw: string): string | undefined {
  if (raw.length > MAX_BYTES || !raw.startsWith('[')) {
    return
  }
  const bytes = strToU8(raw)
  if (bytes.length > MAX_BYTES) {
    return
  }
  const data = btoa(strFromU8(deflateSync(bytes, { level: 1 }), true))
  const packed = JSON.stringify({ bytes: bytes.length, data })
  return packed.length < raw.length ? packed : undefined
}

export function tryWriteRaw(key: string, raw: string): boolean {
  try {
    localStorage.setItem(key, raw)
    return true
  } catch (error) {
    if (error instanceof DOMException && error.name === 'QuotaExceededError') {
      return false
    }
    throw error
  }
}

function packStoredPane(): boolean {
  const pane = localStorage.getItem(PANE_JOURNAL_KEY)
  const packed = pane && packPaneJournal(pane)
  return !!packed && tryWriteRaw(PANE_JOURNAL_KEY, packed)
}

function ownerFallbacks(
  entries: readonly unknown[]
): { all: () => string; latest?: () => string } | undefined {
  const hasHint = (entry: unknown): entry is Record<string, unknown> =>
    isPlainRecord(entry) && isPlainRecord(entry.addition) && isPlainRecord(entry.destinationOwner)
  const owned = entries.filter(hasHint)
  const latest = owned.at(-1)
  if (!latest) {
    return
  }
  const compact = (all: boolean) =>
    JSON.stringify(
      entries.map((entry) =>
        (all || entry === latest) && hasHint(entry)
          ? { ...entry, destinationOwner: undefined }
          : entry
      )
    )
  return { all: () => compact(true), latest: owned.length > 1 ? () => compact(false) : undefined }
}

function writeEntries(key: string, entries: NativeChatComposerDraftJournalSnapshot): boolean {
  const raw = JSON.stringify(entries)
  if (tryWriteRaw(key, raw) || (packStoredPane() && tryWriteRaw(key, raw))) {
    return true
  }
  const fallback = ownerFallbacks(entries)
  return (
    !!fallback &&
    ((!!fallback.latest && tryWriteRaw(key, fallback.latest())) || tryWriteRaw(key, fallback.all()))
  )
}

/** Reserve space once for the smallest fallback, then put back earlier hints if they fit. */
function reclaimHints(save: () => boolean): false | (() => void) {
  const previous = localStorage.getItem(JOURNAL_KEY)
  if (!previous?.includes('"destinationOwner"')) {
    return false
  }
  const entries: unknown = JSON.parse(previous)
  const fallback = Array.isArray(entries) && ownerFallbacks(entries)
  if (!fallback) {
    return false
  }
  let reduced = fallback.all()
  if (reduced.length >= previous.length || localStorage.getItem(JOURNAL_KEY) !== previous) {
    return false
  }
  const replace = (value: string) => {
    try {
      if (localStorage.getItem(JOURNAL_KEY) === reduced && tryWriteRaw(JOURNAL_KEY, value)) {
        reduced = value
      }
    } catch {
      // Losing optional hints cannot invalidate an already saved checkpoint.
    }
  }
  localStorage.setItem(JOURNAL_KEY, reduced)
  let saved = false
  try {
    saved = save()
  } finally {
    if (!saved) {
      replace(previous)
    }
  }
  if (!saved) {
    return false
  }
  if (fallback.latest) {
    replace(fallback.latest())
  }
  return () => replace(previous)
}

export function writePaneMarkers(writes: (() => boolean)[]): boolean | (() => void) {
  try {
    let failed = writes.filter((write) => !write())
    if (failed.length && packStoredPane()) {
      failed = failed.filter((write) => !write())
    }
    return !failed.length || reclaimHints(() => failed.filter((write) => write()).length > 0)
  } catch {
    // A refused marker leaves the saved copy in IndexedDB.
    return false
  }
}

function writePaneJournal(
  raw: string,
  compact?: () => NativeChatComposerDraftJournalSnapshot
): boolean {
  let smallest = raw
  const attempt = (value: string) => {
    if (tryWriteRaw(PANE_JOURNAL_KEY, value)) {
      return true
    }
    const packed = packPaneJournal(value)
    const candidate = packed ?? value
    if (candidate.length < smallest.length) {
      smallest = candidate
    }
    return !!packed && tryWriteRaw(PANE_JOURNAL_KEY, packed)
  }
  return (
    attempt(raw) ||
    (!!compact && attempt(JSON.stringify(compact()))) ||
    !!reclaimHints(() => tryWriteRaw(PANE_JOURNAL_KEY, smallest))
  )
}

export function writeDraftJournal(
  key: string,
  entries: NativeChatComposerDraftJournalSnapshot,
  compact?: () => NativeChatComposerDraftJournalSnapshot
): boolean {
  try {
    if (!entries.length) {
      localStorage.removeItem(key)
      return true
    }
    if (key === PANE_JOURNAL_KEY) {
      return writePaneJournal(JSON.stringify(entries), compact)
    }
    // Older readers apply the addition without a receipt. Retire its source in that same write.
    const legacy: (NativeChatComposerDraftJournalSnapshot[number] & {
      legacyLaunchRemoval: true
    })[] = []
    for (const entry of entries) {
      if ('addition' in entry && entry.addition.launchSource) {
        const { at, run } = entry
        legacy.push({
          scopeKey: entry.addition.launchSource,
          draft: null,
          at,
          run,
          legacyLaunchRemoval: true
        })
      }
    }
    return writeEntries(key, legacy.length ? [...entries, ...legacy] : entries)
  } catch {
    return false
  }
}
