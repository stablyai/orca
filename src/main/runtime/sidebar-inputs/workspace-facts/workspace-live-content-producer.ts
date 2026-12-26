import {
  workspaceLiveContentEqual,
  type WorkspaceLiveContent
} from '../../../../shared/sidebar-list/feed-facts/workspace-live-content'
import { worktreeIdsEqual } from '../../../../shared/worktree/id'
import type { RuntimeLeafRecord } from '../../terminal/records/runtime-terminal-state-records'
import { ProducerRevision } from '../producer-revision'

export type WorkspaceLiveContentSources = {
  /** The window's panes, grouped by the terminal they show. */
  leafGroups(): Iterable<readonly RuntimeLeafRecord[]>
  /** This host's live terminals in a workspace. */
  countLivePtys(worktreeId: string): number
}

/** Refresh live terminal content through the activity producer's per-workspace funnel, including PTY binds, exits and verdicts. */
export class WorkspaceLiveContentProducer {
  readonly revision = new ProducerRevision()
  private readonly content = new Map<string, WorkspaceLiveContent>()

  constructor(private readonly sources: WorkspaceLiveContentSources) {}

  refresh(worktreeId: string): void {
    const next = this.read(worktreeId)
    const previous = this.content.get(worktreeId)
    const idle = next.liveTerminalCount === 0 && !next.hasAttachedPty
    if (idle ? !previous : previous && workspaceLiveContentEqual(previous, next)) {
      return
    }
    if (idle) {
      this.content.delete(worktreeId)
    } else {
      this.content.set(worktreeId, next)
    }
    this.revision.bump()
  }

  snapshot(): Record<string, WorkspaceLiveContent> {
    return Object.fromEntries(this.content)
  }

  private read(worktreeId: string): WorkspaceLiveContent {
    let hasAttachedPty = false
    for (const group of this.sources.leafGroups()) {
      for (const leaf of group) {
        if (leaf.connected && worktreeIdsEqual(leaf.worktreeId, worktreeId)) {
          hasAttachedPty = true
          break
        }
      }
      if (hasAttachedPty) {
        break
      }
    }
    return {
      liveTerminalCount: this.sources.countLivePtys(worktreeId),
      hasAttachedPty
    }
  }
}
