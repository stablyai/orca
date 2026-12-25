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
  mergeOverlayEntry,
  migrateStoredSessionIntoOverlay,
  removeWorkspacesFromOverlayEntry
} from './remote-server-desktop-overlay-mutate'
import {
  isOverlayEntryEmpty,
  newOverlayEntry,
  OVERLAY_VERSION,
  parsePersistedOverlayFile,
  type PersistedServerOverlay
} from './remote-server-desktop-overlay-parse'
import {
  addCommittedMoveDrafts,
  followSavedSession,
  followsSavedSession,
  isMoveHandedOver,
  releaseStagedDrafts,
  stageMovedDrafts,
  type CommittedMoveDrafts,
  type MovedDrafts
} from './remote-server-moved-drafts'
import type { OverlayHeldOutsideWindow } from './remote-server-draft-hand-over'
import { keepTextOfClosedWindow } from './remote-server-draft-origins'
import { applyContentPatchToEntry } from './remote-server-overlay-content-patch'
import type { RecoveredTextsByPage } from './remote-server-recovered-texts'
import { UnreadMovedDrafts } from './remote-server-unread-moved-drafts'
import type { PureClientPartitionsHooks } from './remote-server-layout-types'
import { MergedOverlays } from './remote-server-merged-overlays'
import { PerServerJsonFile } from './per-server-json-file'
import { RemoteServerTabSelectionStore } from './remote-server-tab-selection-store'

export const REMOTE_SERVER_DESKTOP_OVERLAY_FILE_NAME = 'remote-server-desktop-overlay.json'

type OverlayHooks = Pick<
  PureClientPartitionsHooks,
  'readMovedDrafts' | 'isMoveReloadPending' | 'getLiveWindowKeys'
>

export class RemoteServerDesktopOverlayStore {
  private hooks: OverlayHooks = {}
  private readonly recoveredTexts = new Map<string, RecoveredTextsByPage>()
  private readonly file: PerServerJsonFile<PersistedServerOverlay>
  private readonly entries: Map<string, PersistedServerOverlay>
  private readonly tabSelection: RemoteServerTabSelectionStore
  private readonly unreadMoved = new UnreadMovedDrafts()
  private readonly mergedCache = new MergedOverlays()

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

  initialize(profileDirectory: string, hooks: OverlayHooks = {}): void {
    this.hooks = hooks
    this.mergedCache.clear()
    this.unreadMoved.clear()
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
    const entry = existing ?? newOverlayEntry()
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

  /** A window closes before it can say that its last tab left with an unsaved text. */
  releaseClosedWindow(windowKey: string): void {
    const live = this.hooks.getLiveWindowKeys?.() ?? []
    const isWindowLive = (key: string): boolean => live.includes(key)
    for (const [environmentId, { byWindow }] of this.entries) {
      const draftsRemove = Object.keys(byWindow[windowKey]?.drafts ?? {})
      for (const tabKey of draftsRemove) {
        keepTextOfClosedWindow(byWindow, windowKey, tabKey, isWindowLive)
      }
      if (draftsRemove.length > 0) {
        this.applyPatch(environmentId, windowKey, { draftsRemove }, isWindowLive, {
          draft: () => true
        })
      }
    }
    this.recoveredTexts.forEach((pages) => pages.delete(windowKey))
  }

  private applyContentPatch(
    environmentId: string,
    windowKey: string,
    patch: Omit<PureClientDesktopOverlayPatch, 'tabSelectionSet'>,
    isWindowLive?: (key: string) => boolean,
    heldOutside?: OverlayHeldOutsideWindow
  ): boolean {
    this.file.markMutated(environmentId)
    const entry = this.entries.get(environmentId) ?? newOverlayEntry()
    this.entries.set(environmentId, entry)
    const heldByPages: RecoveredTextsByPage = this.recoveredTexts.get(environmentId) ?? new Map()
    this.recoveredTexts.set(environmentId, heldByPages)
    const moved = {
      isUnread: this.isWindowWithoutMovedDrafts(environmentId, windowKey),
      isReloadPending: this.hooks.isMoveReloadPending?.() === true
    }
    const changed = applyContentPatchToEntry(
      entry,
      windowKey,
      patch,
      heldByPages,
      moved,
      isWindowLive,
      heldOutside
    )
    if (changed) {
      this.file.scheduleSave()
    }
    if (isOverlayEntryEmpty(entry)) {
      this.entries.delete(environmentId)
      this.mergedCache.delete(environmentId)
      return false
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
    const entry = this.entries.get(environmentId) ?? newOverlayEntry()
    // An earlier move's edits no window has read yet; this one must not replace them.
    releaseStagedDrafts(entry, this.hooks.readMovedDrafts ?? (() => null))
    this.writeMoved(environmentId, entry, stageMovedDrafts(entry, moved))
  }

  private writeMoved(
    environmentId: string,
    entry: PersistedServerOverlay,
    takeBack: () => void
  ): void {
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
  addCommittedMoveDrafts(environmentId: string, moved: CommittedMoveDrafts): void {
    const entry = this.entries.get(environmentId) ?? newOverlayEntry()
    const added = addCommittedMoveDrafts(entry, moved)
    if (!added) {
      return
    }
    this.file.markMutated(environmentId)
    this.writeMoved(environmentId, entry, added.takeBack)
    if (added.holdsEdits) {
      this.unreadMoved.arrived(environmentId, this.hooks.getLiveWindowKeys?.() ?? [])
    }
  }

  isWindowWithoutMovedDrafts = this.unreadMoved.isUnreadBy

  /** `saved`: the session windows save to before they settle on the server; a discard there counts from now on. */
  noteWindowReadDrafts(
    environmentId: string,
    windowKey: string,
    saved?: WorkspaceSessionState
  ): void {
    const entry = this.entries.get(environmentId)
    const isFirstRead = this.unreadMoved.noteRead(environmentId, windowKey)
    if (isFirstRead && saved && entry && !entry.draftsInitialized) {
      this.followSavedOnceRead(environmentId, entry, saved)
    }
  }

  private followSavedOnceRead(
    environmentId: string,
    entry: PersistedServerOverlay,
    saved: WorkspaceSessionState
  ): void {
    const isUnread = this.hooks
      .getLiveWindowKeys?.()
      .some((key) => this.isWindowWithoutMovedDrafts(environmentId, key))
    if (!isUnread && followSavedSession(entry, saved, false)) {
      this.saveMovedDrafts(environmentId)
    }
  }

  /** Whether a move's edits reached the windows of its host, or will at their next read. */
  isMoveHandedOver(environmentId: string, migrationId: string): boolean {
    return isMoveHandedOver(this.entries.get(environmentId), migrationId)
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
    return this.mergedCache.read(environmentId, entry, selection)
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
    this.followSavedOnceRead(environmentId, entry, saved)
    return mergeOverlayEntry(entry, this.tabSelection.get(environmentId), saved)
  }

  private releaseStaged(environmentId: string, entry: PersistedServerOverlay): void {
    const { readMovedDrafts } = this.hooks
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

  /** Unsaved texts are on disk when this returns; throws when that failed. */
  flushOrThrow(): void {
    this.file.flushOrThrow()
  }

  remove(environmentId: string): void {
    this.recoveredTexts.delete(environmentId)
    this.mergedCache.delete(environmentId)
    this.unreadMoved.remove(environmentId)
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
