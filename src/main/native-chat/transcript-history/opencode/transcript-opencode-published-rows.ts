import { OPENCODE_TRANSCRIPT_MAX_WINDOW } from '../../../../shared/agent-session/lifecycle/provider-handles/opencode-transcript-page-limit'
import { pruneOpenCodeFingerprintCache } from './transcript-opencode-fingerprint-window'
import type { OpenCodeTranscriptItem } from './transcript-opencode-sqlite-query'

/** Role and id of each message a row yields, in order. */
function rowShapes(items: readonly OpenCodeTranscriptItem[]): Map<number, string> {
  const shapes = new Map<number, string>()
  for (const { rowid, message } of items) {
    shapes.set(rowid, `${shapes.get(rowid) ?? ''}${message.role}\u0000${message.id}\u0000`)
  }
  return shapes
}

/** What a live OpenCode subscription has published, bounded to the newest transcript window. */
export function createOpenCodePublishedRows(agent?: 'zcode') {
  const fingerprints = new Map<number, string>()
  const shapes = new Map<number, string>()
  let newestRowId = 0
  return {
    get fingerprints(): ReadonlyMap<number, string> {
      return fingerprints
    },
    get newestRowId(): number {
      return newestRowId
    },
    remember(items: readonly OpenCodeTranscriptItem[]): void {
      for (const item of items) {
        fingerprints.set(item.rowid, item.fingerprint)
        newestRowId = Math.max(newestRowId, item.rowid)
      }
      for (const [rowid, shape] of rowShapes(items)) {
        shapes.set(rowid, shape)
      }
      // Both maps hold the same rows in the same order, so they evict alike.
      pruneOpenCodeFingerprintCache(fingerprints, OPENCODE_TRANSCRIPT_MAX_WINDOW, agent)
      pruneOpenCodeFingerprintCache(shapes, OPENCODE_TRANSCRIPT_MAX_WINDOW, agent)
    },
    clear(): void {
      fingerprints.clear()
      shapes.clear()
      newestRowId = 0
    },
    /** Published rows whose content has changed since. */
    rewritten(items: readonly OpenCodeTranscriptItem[]): OpenCodeTranscriptItem[] {
      return items.filter(
        (item) => item.rowid <= newestRowId && fingerprints.get(item.rowid) !== item.fingerprint
      )
    },
    /** False when a rewrite adds, drops or retypes a message: only a replacement can publish that. */
    keepShape(items: readonly OpenCodeTranscriptItem[]): boolean {
      for (const [rowid, shape] of rowShapes(items)) {
        if (shapes.get(rowid) !== shape) {
          return false
        }
      }
      return true
    }
  }
}
