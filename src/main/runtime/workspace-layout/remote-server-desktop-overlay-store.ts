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
  type OverlayHeldOutsideWindow
} from './remote-server-desktop-overlay-mutate'
import {
  isOverlayEntryEmpty,
  OVERLAY_VERSION,
  parsePersistedOverlayFile,
  type PersistedServerOverlay
} from './remote-server-desktop-overlay-parse'
import {
  followSavedSession,
  followsSavedSession,
  isMoveHandedOver,
  releaseStagedDrafts,
  stageMovedDrafts,
  type MovedDrafts
} from './remote-server-moved-drafts'
import {
  dropRecoveredTexts,
  withoutRecoveredTexts,
  type RecoveredTextsByPage
} from './remote-server-recovered-texts'
import {
  draftWorkspaceKeys,
  markUnlistedTexts,
  removeWorkspacesFromOverlayEntry,
  WorkspacesRemovedHere,
  type ListedLayouts
} from './remote-server-unlisted-workspaces'
import { keepTextOfClosedWindow } from './remote-server-draft-origins'
import type { PureClientPartitionsHooks } from './remote-server-layout-types'
import { PerServerJsonFile } from './per-server-json-file'
import { RemoteServerTabSelectionStore } from './remote-server-tab-selection-store'

export const REMOTE_SERVER_DESKTOP_OVERLAY_FILE_NAME = 'remote-server-desktop-overlay.json'

type OverlayHooks = Pick<
  PureClientPartitionsHooks,
  'readMovedDrafts' | 'isMoveReloadPending' | 'getLiveWindowKeys'
>

export class RemoteServerDesktopOverlayStore {
  private hooks: OverlayHooks = {}
  private readonly removedHere = new WorkspacesRemovedHere()
  private readonly recoveredTexts = new Map<string, RecoveredTextsByPage>()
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

  initialize(profileDirectory: string, hooks: OverlayHooks = {}): void {
    this.hooks = hooks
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

  /** The server's list changed: these are the workspaces it names now. */
  noteListed(environmentId: string, listed: ListedLayouts): void {
    this.removedHere.noteListed(environmentId, listed)
    const entry = this.entries.get(environmentId)
    if (entry && markUnlistedTexts(entry, listed)) {
      this.mergedCache.delete(environmentId)
      this.file.markMutated(environmentId)
      this.file.scheduleSave()
    }
  }

  draftWorkspaceKeys = (environmentId: string): string[] =>
    draftWorkspaceKeys(this.entries.get(environmentId))

  /** Removed here, or gone for good: nothing else deletes what a workspace held. */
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
    const { tabSelectionSet, workspacesRemoved = [], ...sent } = patch
    this.removedHere.note(environmentId, workspacesRemoved, heldOutside?.layoutOf)
    const isRemoved = this.removeWorkspaces(environmentId, workspacesRemoved)
    const contentPatch = this.removedHere.withoutRemoved(environmentId, sent)
    const selectionChanged =
      tabSelectionSet !== undefined && this.tabSelection.apply(environmentId, tabSelectionSet)
    const contentChanged =
      Object.keys(contentPatch).length > 0 &&
      this.applyContentPatch(environmentId, windowKey, contentPatch, isWindowLive, heldOutside)
    const changed = isRemoved || selectionChanged || contentChanged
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
    patch: Omit<PureClientDesktopOverlayPatch, 'tabSelectionSet' | 'workspacesRemoved'>,
    isWindowLive?: (key: string) => boolean,
    heldOutside?: OverlayHeldOutsideWindow
  ): boolean {
    this.file.markMutated(environmentId)
    let entry = this.entries.get(environmentId)
    if (!entry) {
      entry = { draftsInitialized: false, byWindow: {} }
      this.entries.set(environmentId, entry)
    }
    const heldByPages: RecoveredTextsByPage = this.recoveredTexts.get(environmentId) ?? new Map()
    this.recoveredTexts.set(environmentId, heldByPages)
    const isRecovered = dropRecoveredTexts(
      entry,
      heldByPages,
      windowKey,
      patch.draftsRecovered ?? {},
      isWindowLive
    )
    const isPatched = applyOverlayPatchToEntry(
      entry,
      windowKey,
      withoutRecoveredTexts(heldByPages, windowKey, patch),
      isWindowLive,
      heldOutside,
      this.hooks.isMoveReloadPending?.() === true
    )
    const changed = isRecovered || isPatched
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
    const entry: PersistedServerOverlay = this.entries.get(environmentId) ?? {
      draftsInitialized: false,
      byWindow: {}
    }
    // An earlier move's edits no window has read yet; this one must not replace them.
    releaseStagedDrafts(entry, this.hooks.readMovedDrafts ?? (() => null))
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

  /** Every id whose edits reached the windows of this host, or will at their next read. */
  handedOverMoves(environmentId: string): string[] {
    const entry = this.entries.get(environmentId)
    const staged = Object.keys(entry?.byWindow ?? {}).flatMap((key) =>
      key.startsWith(STAGED_KEY_PREFIX) ? [key.slice(STAGED_KEY_PREFIX.length)] : []
    )
    return [...(entry?.movesWithEditsHandled ?? []), ...staged]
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
    this.removedHere.forget(environmentId)
    this.recoveredTexts.delete(environmentId)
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
