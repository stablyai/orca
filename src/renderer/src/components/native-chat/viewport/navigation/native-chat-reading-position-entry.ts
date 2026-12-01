import type { NativeChatHistoryJumpBudget } from './use-native-chat-history-jump'
import {
  KEPT_TRANSCRIPTS_PER_TAB,
  readNativeChatViewMemory,
  writeNativeChatViewMemory,
  type NativeChatViewTab
} from '../../pane/ownership/native-chat-view-memory'

export type NativeChatReadingPosition = { messageId: string; offset: number }

/**
 * Older pages (200 rows each) a bookmark's restores may be charged to reach it; one deeper opens at the end and keeps
 * the bookmark, so a switch never replays a long chat's history.
 */
export const NATIVE_CHAT_RESTORE_MAX_PAGES = 3

/**
 * The kept bookmark: `epoch` names it, `pages` counts the older pages its restores were charged, and `deferred`
 * marks one a restore left unreached, which waits for a later mount instead of being dropped.
 */
export type ReadingPositionEntry = NativeChatReadingPosition & {
  epoch: number
  pages: number
  deferred: boolean
}

/** The one bookmark a restore read, in the lifetime of its tab it read it in. */
type ReadingPositionOwner = {
  tab: NativeChatViewTab
  life: Map<string, unknown> | null
  key: string
  epoch: number
}

let lastEpoch = 0

/** A new bookmark's epoch, above the one it replaces, so a restore of the old one can never match it. */
export function nextEpoch(replaced: ReadingPositionEntry | undefined): number {
  lastEpoch = Math.max(lastEpoch, replaced?.epoch ?? 0) + 1
  return lastEpoch
}

export function readEntry(tab: NativeChatViewTab, key: string): ReadingPositionEntry | undefined {
  return readNativeChatViewMemory<ReadingPositionEntry>(tab, key)
}

/** Changes the owner's bookmark only while it is still the kept one; a replaced, cleared or pruned one stays gone. */
export function updateEntry(
  owner: ReadingPositionOwner,
  change: (entry: ReadingPositionEntry) => ReadingPositionEntry | undefined
): boolean {
  const entry = readEntry(owner.tab, owner.key)
  if (entry?.epoch !== owner.epoch) {
    return false
  }
  const next = change(entry)
  writeNativeChatViewMemory(owner.tab, owner.key, next, KEPT_TRANSCRIPTS_PER_TAB, owner.life)
  return readEntry(owner.tab, owner.key) === next
}

/** Charged before each page is read; a page that read nothing usable is refunded, so a retry gets it back. */
export function restoreBudget(owner: ReadingPositionOwner): NativeChatHistoryJumpBudget {
  return {
    charge: () => {
      const entry = readEntry(owner.tab, owner.key)
      return (
        entry?.epoch === owner.epoch &&
        entry.pages < NATIVE_CHAT_RESTORE_MAX_PAGES &&
        updateEntry(owner, (kept) => ({ ...kept, pages: kept.pages + 1 }))
      )
    },
    refund: () => {
      updateEntry(owner, (kept) => (kept.pages > 0 ? { ...kept, pages: kept.pages - 1 } : kept))
    }
  }
}

/** One chat tab's transcript, as a restore names what it belongs to and the history jump checks it. */
export function nativeChatRestoreIdentity(
  tabId: string | undefined,
  transcriptKey: string
): string {
  return `${tabId ?? ''}:${transcriptKey}`
}

/** A takeover's effect on the kept bookmark: retired, or marked unreached if it was the one being restored. */
export function takeOverEntry(
  at: Omit<ReadingPositionOwner, 'epoch'>,
  retire: boolean,
  restoringEpoch: number | undefined
): void {
  const kept = readEntry(at.tab, at.key)
  if (!kept) {
    return
  }
  const owner = { ...at, epoch: kept.epoch }
  if (retire) {
    updateEntry(owner, () => undefined)
  } else if (restoringEpoch === kept.epoch) {
    updateEntry(owner, (entry) => (entry.deferred ? entry : { ...entry, deferred: true }))
  }
}
