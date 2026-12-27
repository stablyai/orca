// Event-driven watch on Antigravity's .system_generated/subagents directory for Swarm kill markers.

import { watch, type FSWatcher } from 'node:fs'
import { dirname } from 'node:path'
import { watchedDirectoryDeletionCheck } from '../../../shared/file-watch/windows-deleted-directory-watch'
import { antigravitySubagentsDirPath } from '../transcripts/antigravity-brain-paths'
import { isTerminalChildState } from './antigravity-child-state'
import type { AntigravityChildRoster } from './antigravity-child-roster'

export class SubagentKillWatch {
  private watcher: FSWatcher | null = null
  private attachDisabled = false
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
    if (
      this.watcher === null &&
      !this.attachDisabled &&
      !this.tryAttach('subagents', this.subagentsDir) &&
      !this.tryAttach('parent', this.parentDir)
    ) {
      this.attachDisabled = true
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
    if (this.tryAttach('subagents', this.subagentsDir)) {
      this.markSweepAll()
      this.onDirty()
      return
    }
    if (!this.tryAttach('parent', this.parentDir)) {
      this.attachDisabled = true
    }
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
    this.pendingAdmissionId = null
  }

  dispose(): void {
    this.close()
    this.attachDisabled = false
    this.dirtyIds.clear()
    this.sweepAll = false
  }

  private tryAttach(kind: 'subagents' | 'parent', dirPath: string): boolean {
    const isDirDeleted = watchedDirectoryDeletionCheck(dirPath)
    try {
      const next = watch(dirPath, { persistent: false }, (event, filename) => {
        if (this.watcher !== next) {
          return
        }
        if (isDirDeleted(event, filename)) {
          // Closing ends libuv's re-arm loop; the next scheduled syncWatching re-attaches.
          this.close()
          return
        }
        this.handleEvent(kind, typeof filename === 'string' ? filename : null)
      })
      next.unref?.()
      next.on('error', () => {
        if (this.watcher === next) {
          this.close()
          this.attachDisabled = true
        }
      })
      this.close()
      this.watcher = next
      return true
    } catch {
      return false
    }
  }

  private handleEvent(kind: 'subagents' | 'parent', filename: string | null): void {
    if (kind === 'parent') {
      if (filename !== null && filename !== 'subagents') {
        return
      }
      if (this.tryAttach('subagents', this.subagentsDir)) {
        this.markSweepAll()
        this.onDirty()
      }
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
