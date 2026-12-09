// Separate per-window overlay store for desktop-only state on pure-client paired servers:
// unsaved editor drafts and local webview pages (browserRuntimeEnvironmentId === null).
// Stored outside profile-state.db and outside remote-server-last-seen.json so typing pauses
// coalesce and never rewrite multi-MB layout snapshots or clobber sibling windows.

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type {
  PureClientDesktopOverlay,
  PureClientDesktopOverlayPatch
} from '../../../shared/workspace-session/pure-client-desktop-overlay'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import { AtomicSnapshotWriter } from '../../persistence/atomic-snapshot-writer'
import {
  applyOverlayPatchToEntry,
  mergeOverlayEntry,
  migrateStoredSessionIntoOverlay,
  removeWorkspacesFromOverlayEntry
} from './remote-server-desktop-overlay-mutate'
import {
  OVERLAY_VERSION,
  parsePersistedOverlayFile,
  type PersistedOverlayFile,
  type PersistedServerOverlay
} from './remote-server-desktop-overlay-parse'

export const REMOTE_SERVER_DESKTOP_OVERLAY_FILE_NAME = 'remote-server-desktop-overlay.json'
const DEFAULT_SAVE_DEBOUNCE_MS = 2_000

export class RemoteServerDesktopOverlayStore {
  private readonly entries = new Map<string, PersistedServerOverlay>()
  private readonly mutatedEnvs = new Set<string>()
  private writer: AtomicSnapshotWriter | null = null
  private saveTimer: ReturnType<typeof setTimeout> | null = null
  private loadPromise: Promise<void> = Promise.resolve()
  private loadGeneration = 0
  private dirty = false

  constructor(private readonly debounceMs = DEFAULT_SAVE_DEBOUNCE_MS) {}

  initialize(profileDirectory: string): void {
    const filePath = join(profileDirectory, REMOTE_SERVER_DESKTOP_OVERLAY_FILE_NAME)
    this.writer = new AtomicSnapshotWriter(() => filePath, { skipUnchanged: true })
    this.loadGeneration += 1
    const generation = this.loadGeneration
    this.entries.clear()
    this.mutatedEnvs.clear()
    this.dirty = false
    this.loadPromise = this.loadFromDisk(filePath, generation)
  }

  ready(): Promise<void> {
    return this.loadPromise
  }

  private async loadFromDisk(filePath: string, generation: number): Promise<void> {
    try {
      const raw = await readFile(filePath, 'utf8')
      if (generation !== this.loadGeneration) {
        return
      }
      const parsed = parsePersistedOverlayFile(JSON.parse(raw))
      let removedBeforeLoad = false
      for (const [envId, entry] of parsed) {
        if (this.mutatedEnvs.has(envId)) {
          if (!this.entries.has(envId)) {
            removedBeforeLoad = true
          }
          continue
        }
        this.entries.set(envId, entry)
      }
      if (removedBeforeLoad) {
        this.scheduleSave()
      }
    } catch {
      // Missing or unreadable overlay file starts empty.
    }
  }

  isInitialized(environmentId: string): boolean {
    return this.entries.get(environmentId)?.draftsInitialized === true
  }

  /** Migrate pre-handover drafts and local webview pages from the frozen runtime:* partition ONCE (M2, R4-2). */
  migrateFromStoredSession(
    environmentId: string,
    readStoredSession: () => WorkspaceSessionState | null | undefined
  ): void {
    const existing = this.entries.get(environmentId)
    if (existing?.draftsInitialized) {
      return
    }
    this.mutatedEnvs.add(environmentId)
    const entry: PersistedServerOverlay = existing ?? { draftsInitialized: false, byWindow: {} }
    migrateStoredSessionIntoOverlay(environmentId, entry, readStoredSession())
    this.entries.set(environmentId, entry)
    this.scheduleSave()
  }

  /** Trim drafts and local browser pages belonging to workspaces deleted on the server. */
  removeWorkspaces(environmentId: string, removedWorktreeIds: readonly string[]): boolean {
    const entry = this.entries.get(environmentId)
    if (!entry || removedWorktreeIds.length === 0) {
      return false
    }
    const changed = removeWorkspacesFromOverlayEntry(entry, removedWorktreeIds)
    if (changed) {
      this.mutatedEnvs.add(environmentId)
      this.scheduleSave()
    }
    return changed
  }

  /** Apply an incremental per-window patch without overwriting sibling windows (M1, S3). */
  applyPatch(
    environmentId: string,
    windowKey: string,
    patch: PureClientDesktopOverlayPatch,
    isWindowLive?: (key: string) => boolean
  ): boolean {
    this.mutatedEnvs.add(environmentId)
    let entry = this.entries.get(environmentId)
    if (!entry) {
      entry = { draftsInitialized: false, byWindow: {} }
      this.entries.set(environmentId, entry)
    }
    const changed = applyOverlayPatchToEntry(entry, windowKey, patch, isWindowLive)
    if (!entry.draftsInitialized && Object.keys(entry.byWindow).length === 0) {
      this.entries.delete(environmentId)
      return false
    }
    if (changed) {
      this.scheduleSave()
    }
    return changed
  }

  getMerged(environmentId: string): PureClientDesktopOverlay | null {
    const entry = this.entries.get(environmentId)
    return entry ? mergeOverlayEntry(entry) : null
  }

  remove(environmentId: string): void {
    this.mutatedEnvs.add(environmentId)
    if (this.entries.delete(environmentId)) {
      this.scheduleSave()
    }
  }

  flushSync(): void {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer)
      this.saveTimer = null
    }
    if (!this.dirty || !this.writer) {
      return
    }
    this.dirty = false
    this.writer.writeSync(() => this.serialize())
  }

  dispose(): void {
    this.loadGeneration += 1
    this.flushSync()
  }

  private scheduleSave(): void {
    this.dirty = true
    if (!this.writer || this.saveTimer) {
      return
    }
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null
      if (!this.dirty || !this.writer) {
        return
      }
      this.dirty = false
      void this.writer.write(() => this.serialize()).catch(() => {})
    }, this.debounceMs)
    this.saveTimer.unref?.()
  }

  private serialize(): string {
    const file: PersistedOverlayFile = {
      version: OVERLAY_VERSION,
      servers: Object.fromEntries(this.entries)
    }
    return JSON.stringify(file)
  }
}
