import type { PublishedEscapeTail } from './runtime-terminal-stream-consumers'
import {
  advancePartialEscapeTailWithState,
  GROUND_PARTIAL_ESCAPE_TAIL_STATE
} from '#shared/terminal/protocol/escape/terminal-partial-escape-tail'
import type { PartialEscapeTailState } from '#shared/terminal/protocol/escape/terminal-partial-escape-tail'

/** Pre-scanned boundary transition computed once per chunk in runtime ingestion. */
export type PreScannedEscapeBoundary = {
  readonly beforeStatePrefix: string
  readonly afterStatePrefix: string
}

/** Tracks the escape sequence a PTY chunk ends inside, for headless emulation and renderer delivery. */
export class PtyEscapeTails {
  private readonly tails = new Map<string, PartialEscapeTailState>()
  // Single-slot handoff from synchronous onPtyData into the immediately following acceptPtyDataForRenderer call.
  private lastBoundary: ({ ptyId: string; data: string } & PreScannedEscapeBoundary) | null = null

  clear(ptyId: string): void {
    this.tails.delete(ptyId)
    if (this.lastBoundary?.ptyId === ptyId) {
      this.lastBoundary = null
    }
  }

  /** The unfinished escape that all output so far ends in. */
  tailOf(ptyId: string): string {
    return this.tails.get(ptyId)?.tail ?? ''
  }

  /** Advance the per-PTY partial-escape tail once and cache its boundary transition for immediate delivery handoff. */
  advance(ptyId: string, data: string): PublishedEscapeTail {
    const previous = this.tails.get(ptyId) ?? GROUND_PARTIAL_ESCAPE_TAIL_STATE
    // Coalesced output can split into multiple phone frames. Reuse the search for the first ESC.
    const first = !previous.tail ? data.indexOf('\x1b') : undefined
    const next = advancePartialEscapeTailWithState(previous.tail, data, first)
    if (next.tail.length > 0) {
      this.tails.set(ptyId, next)
    } else {
      this.tails.delete(ptyId)
    }
    this.lastBoundary = {
      ptyId,
      data,
      beforeStatePrefix: previous.statePrefix,
      afterStatePrefix: next.statePrefix
    }
    return {
      before: previous.tail,
      after: next.tail,
      beforeEsc: first === -1 ? data.length : first
    }
  }

  /** Consume the escape-boundary transition pre-scanned by the just-finished onPtyData call for this chunk. */
  consumeLastBoundary(ptyId: string, data: string): PreScannedEscapeBoundary | undefined {
    const cached = this.lastBoundary
    if (cached === null || cached.ptyId !== ptyId || cached.data !== data) {
      return undefined
    }
    this.lastBoundary = null
    return cached
  }
}
