import type {
  RuntimePtyWorktreeRecord,
  RuntimeLeafRecord,
  RuntimePtyTitleTrackerEntry
} from '../records/runtime-terminal-state-records'
import { detectAgentStatusFromTitle } from '#shared/agent-status/title/agent-title-status'
import {
  getLeafDisplayRecord,
  getPtyDisplayRecord
} from '../../workspaces/process-listing/runtime-worktree-status-projection'
import type { TitleDisplayClear } from '../../workspaces/process-listing/runtime-worktree-status-projection'

export type TrackedTerminalTitlesHost = {
  getPty(ptyId: string): RuntimePtyWorktreeRecord | undefined
  getLeaves(ptyId: string): readonly RuntimeLeafRecord[]
  getTracker(ptyId: string): RuntimePtyTitleTrackerEntry['tracker'] | undefined
}

/** What each terminal's title is, and what it shows while a stale spinner's clear stands over it. */
export class TrackedTerminalTitles {
  constructor(private readonly host: TrackedTerminalTitlesHost) {}

  /** Raw last title from main's tracked PTY/leaf records — the title surface
   *  the tracker (live bytes + synthetic frames) keeps current. */
  raw(ptyId: string): string | null {
    const recordTitle = this.host.getPty(ptyId)?.lastOscTitle
    if (recordTitle) {
      return recordTitle
    }
    for (const leaf of this.host.getLeaves(ptyId)) {
      if (leaf.lastOscTitle) {
        return leaf.lastOscTitle
      }
    }
    return null
  }

  unpersisted(ptyId: string | null): string | null {
    if (!ptyId || this.raw(ptyId) !== null) {
      return null
    }
    // Why: a manual title is authoritative until explicitly cleared with null.
    const pty = this.host.getPty(ptyId)
    if (pty && pty.title !== null) {
      return null
    }
    return this.host.getTracker(ptyId)?.getLastNormalizedTitle() ?? null
  }

  /** Display fallback for identities intentionally omitted from liveness records. */
  display(ptyId: string): string | null {
    return (
      this.displayClear(ptyId)?.title ??
      this.raw(ptyId) ??
      this.host.getTracker(ptyId)?.getLastNormalizedTitle() ??
      null
    )
  }

  /** Synthetic hook titles bypass both xterms; mobile snapshots must prefer main's tracker over serialized lastTitle. */
  preferForSnapshot<T extends { lastTitle?: string }>(ptyId: string, snapshot: T): T {
    const tracked = this.display(ptyId)
    if (!tracked) {
      return snapshot
    }
    return { ...snapshot, lastTitle: tracked }
  }

  /** The stale-working timer's display-only clear of this PTY's native title, while it stands. */
  displayClear(ptyId: string | null | undefined): TitleDisplayClear | null {
    const clear = ptyId ? this.host.getPty(ptyId)?.titleDisplayClear : null
    return clear ? { ...clear, status: detectAgentStatusFromTitle(clear.title) } : null
  }

  ptyDisplayRecord(pty: RuntimePtyWorktreeRecord): RuntimePtyWorktreeRecord {
    return getPtyDisplayRecord(pty, this.displayClear(pty.ptyId))
  }

  leafDisplayRecord(leaf: RuntimeLeafRecord): RuntimeLeafRecord {
    return getLeafDisplayRecord(leaf, this.displayClear(leaf.ptyId))
  }
}
