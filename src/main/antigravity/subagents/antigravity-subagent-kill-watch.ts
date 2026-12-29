// Event-driven watch on Antigravity's .system_generated/subagents directory for Swarm kill markers.

import { access } from 'node:fs/promises'
import { dirname } from 'node:path'
import {
  watchDirectoryEntries,
  type DirectoryEntryWatch
} from '../../filesystem/directory-entry-watch'
import { antigravitySubagentsDirPath } from '../transcripts/antigravity-brain-paths'
import { isTerminalChildState } from './antigravity-child-state'
import type { AntigravityChildRoster } from './antigravity-child-roster'

export class SubagentKillWatch {
  private watcher: DirectoryEntryWatch | null = null
  private attachDisabled = false
  /** The subagents folder existed but its watch failed: only an event for it tries again. */
  private subagentsTried = false
  private readonly dirtyIds = new Set<string>()
  private sweepAll = false
  private pendingAdmissionId: string | null = null
  private readonly subagentsDir: string
  private readonly parentDir: string

  constructor(
    brainDir: string,
    rootSessionId: string,
    private readonly isTrackedLiveSwarm: (id: string) => boolean,
    private readonly hasLiveSwarm: () => boolean,
    private readonly onDirty: () => void
  ) {
    this.subagentsDir = antigravitySubagentsDirPath(brainDir, rootSessionId)
    this.parentDir = dirname(this.subagentsDir)
  }

  hasPending(): boolean {
    return this.sweepAll || this.dirtyIds.size > 0
  }

  // Attach before baseline metadata reads so kills landing during admission or emit are never missed.
  prepareForMember(id: string): void {
    if (this.watcher === null && !this.attachDisabled) {
      this.attach('subagents')
    }
    this.pendingAdmissionId = id
  }

  finishMember(): void {
    this.pendingAdmissionId = null
  }

  syncWatching(enabled: boolean): void {
    if (!enabled || !this.hasLiveSwarm()) {
      this.close()
      return
    }
    if (this.watcher !== null || this.attachDisabled) {
      return
    }
    this.attach('subagents')
  }

  markSweepAll(onlyIfLive = false): void {
    if (onlyIfLive && !this.hasLiveSwarm()) {
      return
    }
    this.sweepAll = true
  }

  takeTargets(includeSweepAll = true): 'all' | Set<string> | null {
    if (includeSweepAll && this.sweepAll) {
      this.sweepAll = false
      this.dirtyIds.clear()
      return 'all'
    }
    if (this.dirtyIds.size === 0) {
      return null
    }
    const ids = new Set(this.dirtyIds)
    this.dirtyIds.clear()
    return ids
  }

  requeueIds(ids: Iterable<string>): void {
    for (const id of ids) {
      if (this.isTrackedLiveSwarm(id)) {
        this.dirtyIds.add(id)
      }
    }
  }

  close(): void {
    this.watcher?.close()
    this.watcher = null
    this.subagentsTried = false
    this.pendingAdmissionId = null
  }

  dispose(): void {
    this.close()
    this.attachDisabled = false
    this.dirtyIds.clear()
    this.sweepAll = false
  }

  /** A missing or unwatchable subagents folder falls back to its parent, which shows when it appears. */
  private attach(kind: 'subagents' | 'parent'): void {
    const isParent = kind === 'parent'
    const next = watchDirectoryEntries(
      isParent ? this.parentDir : this.subagentsDir,
      isParent ? ['subagents'] : 'any',
      (filename) => this.watcher === next && this.handleEvent(kind, filename),
      (wasLive) => {
        if (this.watcher !== next) {
          return
        }
        this.watcher = null
        if (!wasLive && !isParent) {
          this.attach('parent')
        } else {
          // A lost watch is opened again by the next syncWatching.
          this.attachDisabled = !wasLive
        }
      }
    )
    this.watcher?.close()
    this.watcher = next
    void next.ready.then(() => {
      if (this.watcher !== next) {
        return
      }
      // Kills, or the folder itself, can land before the watcher process watches.
      this.markSweepAll()
      this.onDirty()
      if (isParent) {
        this.handleEvent(kind, null)
      }
    })
  }

  private handleEvent(kind: 'subagents' | 'parent', filename: string | null): void {
    if (kind === 'parent') {
      if (filename === null && this.subagentsTried) {
        this.markSweepAll()
        return
      }
      const parentWatch = this.watcher
      void access(this.subagentsDir).then(
        () => {
          if (this.watcher === parentWatch) {
            this.subagentsTried = true
            this.attach('subagents')
          }
        },
        () => {}
      )
      return
    }
    if (!filename) {
      // Coalesce anonymous directory events onto the next scheduled poll instead of sweeping per burst.
      this.markSweepAll()
      return
    }
    if (!filename.endsWith('.json')) {
      return
    }
    const id = filename.slice(0, -5)
    if (this.isTrackedLiveSwarm(id) || this.pendingAdmissionId === id) {
      this.dirtyIds.add(id)
      this.onDirty()
    }
  }
}

export function createSubagentKillWatch(
  brainDir: string,
  rootSessionId: string,
  roster: AntigravityChildRoster,
  onDirty: () => void
): SubagentKillWatch {
  return new SubagentKillWatch(
    brainDir,
    rootSessionId,
    (id) => {
      const child = roster.get(id)
      return child !== undefined && child.kind === 'swarm' && !isTerminalChildState(child.state)
    },
    () => {
      for (const child of roster.values()) {
        if (child.kind === 'swarm' && !isTerminalChildState(child.state)) {
          return true
        }
      }
      return false
    },
    onDirty
  )
}
