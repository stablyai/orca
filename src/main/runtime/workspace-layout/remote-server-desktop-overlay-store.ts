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
  isDraftHandedOver,
  mergeOverlayEntry,
  migrateStoredSessionIntoOverlay,
  removeWorkspacesFromOverlayEntry,
  type OverlayHeldOutsideWindow
} from './remote-server-desktop-overlay-mutate'
import {
  isOverlayEntryEmpty,
  OVERLAY_VERSION,
  parsePersistedOverlayFile,
  type PersistedServerOverlay
} from './remote-server-desktop-overlay-parse'
import {
  addCommittedMoveDrafts,
  followSavedSession,
  followsSavedSession,
  releaseStagedDrafts,
  setMovedDraftsApart,
  stageMovedDrafts,
  type MovedDrafts
} from './remote-server-moved-drafts'
import type { PureClientPartitionsHooks } from './remote-server-layout-types'
import { PerServerJsonFile } from './per-server-json-file'
import { RemoteServerTabSelectionStore } from './remote-server-tab-selection-store'

export const REMOTE_SERVER_DESKTOP_OVERLAY_FILE_NAME = 'remote-server-desktop-overlay.json'

type MoveHooks = Pick<
  PureClientPartitionsHooks,
  'readMovedDrafts' | 'isMoveReloadPending' | 'getLiveWindowKeys'
>

export class RemoteServerDesktopOverlayStore {
  private moveHooks: MoveHooks = {}
  private readonly file: PerServerJsonFile<PersistedServerOverlay>
  private readonly entries: Map<string, PersistedServerOverlay>
  private readonly tabSelection: RemoteServerTabSelectionStore
  /** Windows open since before a move's edits arrived: until they read them, they cannot drop them. */
  private readonly windowsWithoutMovedDrafts = new Map<string, Set<string>>()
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

  initialize(profileDirectory: string, hooks: MoveHooks = {}): void {
    this.moveHooks = hooks
    this.mergedCache.clear()
    this.windowsWithoutMovedDrafts.clear()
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
    if (existing && followsSavedSession(existing)) {
      followSavedSession(existing, readStoredSession(), true)
      this.saveMovedDrafts(environmentId)
    }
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
    heldOutside?: OverlayHeldOutsideWindow
  ): boolean {
    const { tabSelectionSet, ...contentPatch } = patch
    const selectionChanged = tabSelectionSet
      ? this.tabSelection.apply(environmentId, tabSelectionSet)
      : false
    const contentChanged =
      Object.keys(contentPatch).length > 0 &&
      this.applyContentPatch(environmentId, windowKey, contentPatch, isWindowLive, heldOutside)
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
    heldOutside?: OverlayHeldOutsideWindow
  ): boolean {
    this.file.markMutated(environmentId)
    let entry = this.entries.get(environmentId)
    if (!entry) {
      entry = { draftsInitialized: false, byWindow: {} }
      this.entries.set(environmentId, entry)
    }
    const hasNotReadMoved = this.isWindowWithoutMovedDrafts(environmentId, windowKey)
    if (hasNotReadMoved) {
      const ended = patch.draftsRemove?.filter((key) => !isDraftHandedOver(patch, key, heldOutside))
      setMovedDraftsApart(entry, windowKey, ended)
    }
    const changed = applyOverlayPatchToEntry(
      entry,
      windowKey,
      patch,
      isWindowLive,
      heldOutside,
      this.moveHooks.isMoveReloadPending?.() === true || hasNotReadMoved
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

  /**
   * On disk when this returns; throws, with nothing newly staged, when that failed. Synchronous: the move
   * asks for its commit right after, with nothing awaited in between.
   */
  stageMovedDrafts(environmentId: string, moved: MovedDrafts): void {
    // An entry made before the load would replace the drafts saved on disk.
    this.file.assertLoaded()
    this.file.markMutated(environmentId)
    const entry: PersistedServerOverlay = this.entries.get(environmentId) ?? {
      draftsInitialized: false,
      byWindow: {}
    }
    // An earlier move's edits no window has read yet; this one must not replace them.
    releaseStagedDrafts(entry, this.moveHooks.readMovedDrafts ?? (() => null))
    const takeBack = stageMovedDrafts(entry, moved)
    this.mergedCache.delete(environmentId)
    if (isOverlayEntryEmpty(entry)) {
      this.entries.delete(environmentId)
    } else {
      this.entries.set(environmentId, entry)
    }
    try {
      this.file.flushOrThrow()
    } catch (error) {
      takeBack()
      throw error
    }
  }

  /** After `ready()`, for a move that already committed. On disk when this returns; throws otherwise. */
  addCommittedMoveDrafts(
    environmentId: string,
    moved: Pick<MovedDrafts, 'migrationId' | 'drafts'>
  ): void {
    const entry: PersistedServerOverlay = this.entries.get(environmentId) ?? {
      draftsInitialized: false,
      byWindow: {}
    }
    const added = addCommittedMoveDrafts(entry, moved)
    if (!added) {
      return
    }
    this.file.markMutated(environmentId)
    this.mergedCache.delete(environmentId)
    this.entries.set(environmentId, entry)
    try {
      this.file.flushOrThrow()
    } catch (error) {
      added.takeBack()
      throw error
    }
    if (added.holdsEdits) {
      const openWindows = new Set(this.moveHooks.getLiveWindowKeys?.())
      this.windowsWithoutMovedDrafts.set(environmentId, openWindows)
    }
  }

  isWindowWithoutMovedDrafts(environmentId: string, windowKey: string): boolean {
    return this.windowsWithoutMovedDrafts.get(environmentId)?.has(windowKey) === true
  }

  noteWindowReadDrafts(environmentId: string, windowKey: string): void {
    this.windowsWithoutMovedDrafts.get(environmentId)?.delete(windowKey)
  }

  getMerged(environmentId: string): PureClientDesktopOverlay | null {
    const entry = this.entries.get(environmentId)
    const selection = this.tabSelection.get(environmentId)
    if (!entry && !selection) {
      this.mergedCache.delete(environmentId)
      return null
    }
    if (entry) {
      this.releaseStaged(environmentId, entry)
    }
    const cached = this.mergedCache.get(environmentId)
    if (cached && cached.entry === entry && cached.selection === selection) {
      return cached.merged
    }
    const merged = mergeOverlayEntry(entry, selection)
    this.mergedCache.set(environmentId, { entry, selection, merged })
    return merged
  }

  /** Before a window settled on the server: windows still save their edits to its `saved` session. */
  getMergedBeforeSettle(
    environmentId: string,
    saved: WorkspaceSessionState
  ): PureClientDesktopOverlay | null {
    const entry = this.entries.get(environmentId)
    if (!entry) {
      return null
    }
    this.releaseStaged(environmentId, entry)
    if (followSavedSession(entry, saved, false)) {
      this.saveMovedDrafts(environmentId)
    }
    return mergeOverlayEntry(entry, this.tabSelection.get(environmentId), saved)
  }

  private releaseStaged(environmentId: string, entry: PersistedServerOverlay): void {
    const { readMovedDrafts } = this.moveHooks
    if (readMovedDrafts && releaseStagedDrafts(entry, readMovedDrafts)) {
      this.saveMovedDrafts(environmentId)
    }
  }

  /** At once: a crash within the usual delay would bring back an edit discarded since. */
  private saveMovedDrafts(environmentId: string): void {
    this.mergedCache.delete(environmentId)
    this.file.markMutated(environmentId)
    try {
      this.file.flushOrThrow()
    } catch {
      this.file.scheduleSave()
    }
  }

  remove(environmentId: string): void {
    this.mergedCache.delete(environmentId)
    this.windowsWithoutMovedDrafts.delete(environmentId)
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
