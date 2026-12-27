import { deflateSync, inflateSync, strFromU8, strToU8 } from 'fflate'
import type { NativeChatComposerDraftJournalSnapshot } from './native-chat-composer-draft-journal'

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

function packPaneJournal(raw: string): boolean {
  if (raw.length > MAX_BYTES || !raw.startsWith('[')) {
    return false
  }
  const bytes = strToU8(raw)
  if (bytes.length > MAX_BYTES) {
    return false
  }
  const data = btoa(strFromU8(deflateSync(bytes, { level: 1 }), true))
  const packed = JSON.stringify({ bytes: bytes.length, data })
  if (packed.length >= raw.length) {
    return false
  }
  localStorage.setItem(PANE_JOURNAL_KEY, packed)
  return true
}

/** Both keys share physical space. On quota pressure, shrink the pane data and retry ordinary input. */
function writeRaw(key: string, raw: string): boolean {
  try {
    localStorage.setItem(key, raw)
    return true
  } catch (error) {
    if (!(error instanceof DOMException) || error.name !== 'QuotaExceededError') {
      return false
    }
  }
  if (key === PANE_JOURNAL_KEY) {
    return packPaneJournal(raw)
  }
  const pane = localStorage.getItem(PANE_JOURNAL_KEY)
  if (!pane || !packPaneJournal(pane)) {
    return false
  }
  localStorage.setItem(key, raw)
  return true
}

export function writeDraftJournal(
  key: string,
  entries: NativeChatComposerDraftJournalSnapshot
): boolean {
  try {
    if (!entries.length) {
      localStorage.removeItem(key)
      return true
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
    return writeRaw(key, JSON.stringify(legacy.length ? [...entries, ...legacy] : entries))
  } catch {
    return false
  }
}
