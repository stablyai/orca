// Separate per-window overlay store for desktop-only state on pure-client paired servers:
// unsaved editor drafts and local webview pages (browserRuntimeEnvironmentId === null).
// Stored outside profile-state.db and outside remote-server-last-seen.json so typing pauses
// coalesce and never rewrite multi-MB layout snapshots or clobber sibling windows.

import type {
  PureClientDesktopOverlay,
  PureClientDesktopOverlayPatch
} from '../../../shared/workspace-session/pure-client-desktop-overlay'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import {
  applyOverlayPatchToEntry,
  mergeOverlayEntry,
  migrateStoredSessionIntoOverlay,
  removeWorkspacesFromOverlayEntry
} from './remote-server-desktop-overlay-mutate'
import {
  OVERLAY_VERSION,
  parsePersistedOverlayFile,
  type PersistedServerOverlay
} from './remote-server-desktop-overlay-parse'
import { PerServerJsonFile } from './per-server-json-file'

export const REMOTE_SERVER_DESKTOP_OVERLAY_FILE_NAME = 'remote-server-desktop-overlay.json'

export class RemoteServerDesktopOverlayStore {
  private readonly file: PerServerJsonFile<PersistedServerOverlay>
  private readonly entries: Map<string, PersistedServerOverlay>

  constructor(debounceMs?: number) {
    this.file = new PerServerJsonFile(
      REMOTE_SERVER_DESKTOP_OVERLAY_FILE_NAME,
      OVERLAY_VERSION,
      parsePersistedOverlayFile,
      debounceMs
    )
    this.entries = this.file.entries
  }

  initialize(profileDirectory: string): void {
    this.file.initialize(profileDirectory)
  }

  ready(): Promise<void> {
    return this.file.ready()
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
    this.file.markMutated(environmentId)
    const entry: PersistedServerOverlay = existing ?? { draftsInitialized: false, byWindow: {} }
    migrateStoredSessionIntoOverlay(environmentId, entry, readStoredSession())
    this.entries.set(environmentId, entry)
    this.file.scheduleSave()
  }

  /** Trim drafts and local browser pages belonging to workspaces deleted on the server. */
  removeWorkspaces(environmentId: string, removedWorktreeIds: readonly string[]): boolean {
    const entry = this.entries.get(environmentId)
    if (!entry || removedWorktreeIds.length === 0) {
      return false
    }
    const changed = removeWorkspacesFromOverlayEntry(entry, removedWorktreeIds)
    if (changed) {
      this.file.markMutated(environmentId)
      this.file.scheduleSave()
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
    this.file.markMutated(environmentId)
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
      this.file.scheduleSave()
    }
    return changed
  }

  getMerged(environmentId: string): PureClientDesktopOverlay | null {
    const entry = this.entries.get(environmentId)
    return entry ? mergeOverlayEntry(entry) : null
  }

  remove(environmentId: string): void {
    this.file.remove(environmentId)
  }

  flushSync(): void {
    this.file.flushSync()
  }

  dispose(): void {
    this.file.dispose()
  }
}
