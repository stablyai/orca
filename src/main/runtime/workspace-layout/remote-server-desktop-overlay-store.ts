// Separate per-window overlay store for desktop-only state on pure-client paired servers:
// unsaved editor drafts and local webview pages (browserRuntimeEnvironmentId === null), plus shown tabs.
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
  isOverlayEntryEmpty,
  OVERLAY_VERSION,
  parsePersistedOverlayFile,
  type PersistedServerOverlay
} from './remote-server-desktop-overlay-parse'
import { PerServerJsonFile } from './per-server-json-file'
import { RemoteServerTabSelectionStore } from './remote-server-tab-selection-store'

export const REMOTE_SERVER_DESKTOP_OVERLAY_FILE_NAME = 'remote-server-desktop-overlay.json'

export class RemoteServerDesktopOverlayStore {
  private readonly file: PerServerJsonFile<PersistedServerOverlay>
  private readonly entries: Map<string, PersistedServerOverlay>
  private readonly tabSelection: RemoteServerTabSelectionStore
  /** Keyed on both parts, since each file can finish loading after a read. */
  private readonly mergedCache = new Map<
    string,
    {
      readonly entry: PersistedServerOverlay | undefined
      readonly selection: PureClientDesktopOverlay['tabSelectionByWorktree']
      readonly merged: PureClientDesktopOverlay | null
    }
  >()

  constructor(
    debounceMs?: number,
    hasGroup?: (environmentId: string, worktreeId: string, groupId: string) => boolean
  ) {
    this.file = new PerServerJsonFile(
      REMOTE_SERVER_DESKTOP_OVERLAY_FILE_NAME,
      OVERLAY_VERSION,
      parsePersistedOverlayFile,
      debounceMs
    )
    this.entries = this.file.entries
    this.tabSelection = new RemoteServerTabSelectionStore(debounceMs, hasGroup)
  }

  initialize(profileDirectory: string): void {
    this.mergedCache.clear()
    this.file.initialize(profileDirectory)
    this.tabSelection.initialize(profileDirectory)
  }

  async ready(): Promise<void> {
    await Promise.all([this.file.ready(), this.tabSelection.ready()])
  }

  /** Migrate pre-handover drafts and local webview pages from the frozen runtime:* partition ONCE. */
  migrateFromStoredSession(
    environmentId: string,
    readStoredSession: () => WorkspaceSessionState | null | undefined
  ): void {
    const existing = this.entries.get(environmentId)
    if (existing?.draftsInitialized) {
      return
    }
    this.file.markMutated(environmentId)
    const entry: PersistedServerOverlay = existing ?? {
      draftsInitialized: false,
      byWindow: {}
    }
    migrateStoredSessionIntoOverlay(environmentId, entry, readStoredSession())
    this.entries.set(environmentId, entry)
    this.mergedCache.delete(environmentId)
    this.file.scheduleSave()
  }

  /** Trim drafts and local browser pages belonging to workspaces deleted on the server. */
  removeWorkspaces(environmentId: string, removedWorktreeIds: readonly string[]): boolean {
    const entry = this.entries.get(environmentId)
    const entryChanged = entry ? removeWorkspacesFromOverlayEntry(entry, removedWorktreeIds) : false
    if (entryChanged) {
      this.file.markMutated(environmentId)
      this.file.scheduleSave()
    }
    const selectionChanged = this.tabSelection.removeWorkspaces(environmentId, removedWorktreeIds)
    const changed = entryChanged || selectionChanged
    if (changed) {
      this.mergedCache.delete(environmentId)
    }
    return changed
  }

  /** Apply an incremental per-window patch without overwriting sibling windows. */
  applyPatch(
    environmentId: string,
    windowKey: string,
    patch: PureClientDesktopOverlayPatch,
    isWindowLive?: (key: string) => boolean,
    preserveRemovedBrowserTab?: (browserTabId: string) => boolean
  ): boolean {
    const { tabSelectionSet, ...contentPatch } = patch
    const selectionChanged = tabSelectionSet
      ? this.tabSelection.apply(environmentId, tabSelectionSet)
      : false
    const contentChanged =
      Object.keys(contentPatch).length > 0 &&
      this.applyContentPatch(
        environmentId,
        windowKey,
        contentPatch,
        isWindowLive,
        preserveRemovedBrowserTab
      )
    const changed = selectionChanged || contentChanged
    if (changed) {
      this.mergedCache.delete(environmentId)
    }
    return changed
  }

  private applyContentPatch(
    environmentId: string,
    windowKey: string,
    patch: Omit<PureClientDesktopOverlayPatch, 'tabSelectionSet'>,
    isWindowLive?: (key: string) => boolean,
    preserveRemovedBrowserTab?: (browserTabId: string) => boolean
  ): boolean {
    this.file.markMutated(environmentId)
    let entry = this.entries.get(environmentId)
    if (!entry) {
      entry = { draftsInitialized: false, byWindow: {} }
      this.entries.set(environmentId, entry)
    }
    const changed = applyOverlayPatchToEntry(
      entry,
      windowKey,
      patch,
      isWindowLive,
      preserveRemovedBrowserTab
    )
    if (isOverlayEntryEmpty(entry)) {
      this.entries.delete(environmentId)
      this.mergedCache.delete(environmentId)
      return false
    }
    if (changed) {
      this.file.scheduleSave()
    }
    return changed
  }

  getMerged(environmentId: string): PureClientDesktopOverlay | null {
    const entry = this.entries.get(environmentId)
    const selection = this.tabSelection.get(environmentId)
    if (!entry && !selection) {
      this.mergedCache.delete(environmentId)
      return null
    }
    const cached = this.mergedCache.get(environmentId)
    if (cached && cached.entry === entry && cached.selection === selection) {
      return cached.merged
    }
    const merged = mergeOverlayEntry(entry, selection)
    this.mergedCache.set(environmentId, { entry, selection, merged })
    return merged
  }

  remove(environmentId: string): void {
    this.mergedCache.delete(environmentId)
    this.file.remove(environmentId)
    this.tabSelection.remove(environmentId)
  }

  dispose(): void {
    this.mergedCache.clear()
    try {
      this.file.dispose()
    } finally {
      this.tabSelection.dispose()
    }
  }
}
