// Separate per-window overlay store for desktop-only state on pure-client paired servers:
// unsaved editor drafts and local webview pages (browserRuntimeEnvironmentId === null), plus shown tabs.
// Stored outside profile-state.db and outside remote-server-last-seen.json so typing pauses
// coalesce and never rewrite multi-MB layout snapshots or clobber sibling windows.

import type { BackendDesktopOverlayPatch } from '#shared/backend/backend-desktop-state-ipc-channels'
import type {
  PureClientDesktopOverlay,
  PureClientDesktopOverlayPatch
} from '#shared/workspace-session/pure-client-desktop-overlay'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import {
  mergeOverlayEntry,
  migrateStoredSessionIntoOverlay,
  isWindowBucketKey
} from './remote-server-desktop-overlay-mutate'
import {
  isOverlayEntryEmpty,
  newOverlayEntry,
  OVERLAY_VERSION,
  parsePersistedOverlayFile,
  type PersistedServerOverlay
} from './remote-server-desktop-overlay-parse'
import {
  followSavedSession,
  followsSavedSession,
  handedOverMoves,
  isMoveHandedOver,
  type CommittedMoveDrafts,
  type MovedDrafts
} from './remote-server-moved-drafts'
import type { OverlayHeldOutsideWindow } from './remote-server-draft-hand-over'
import { applyContentPatchToEntry } from './remote-server-overlay-content-patch'
import { MovedDraftHandOver } from './remote-server-moved-draft-hand-over'
import { RecoveredTexts } from './remote-server-recovered-texts'
import { addUnreadEntry, holdsRetiredTexts, splitRetiredTexts } from './remote-server-retired-texts'
import { unsavedServerFileKeys } from './remote-server-unsaved-files'
import {
  draftWorkspaceKeys,
  markUnlistedTexts,
  removeWorkspacesFromOverlayEntry,
  WorkspacesRemovedHere,
  type ListedLayouts
} from './remote-server-unlisted-workspaces'
import { keepTextsOfClosedWindow } from './remote-server-draft-origins'
import type { OverlayHooks } from './remote-server-layout-types'
import { TextsSavedToSession } from './remote-server-texts-saved-to-session'
import { MergedOverlays } from './remote-server-merged-overlays'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import { MAIN_WINDOW_KEY } from '#shared/window-ownership/window-claims'
import { PerServerJsonFile } from './per-server-json-file'
import { RemoteServerTabSelectionStore } from './remote-server-tab-selection-store'

export const REMOTE_SERVER_DESKTOP_OVERLAY_FILE_NAME = 'remote-server-desktop-overlay.json'

export class RemoteServerDesktopOverlayStore {
  private checkOwners = false
  private hooks: OverlayHooks = {}
  private readonly removedHere = new WorkspacesRemovedHere()
  private readonly recoveredTexts = new RecoveredTexts()
  private readonly file: PerServerJsonFile<PersistedServerOverlay>
  private readonly entries: Map<string, PersistedServerOverlay>
  private readonly tabSelection: RemoteServerTabSelectionStore
  readonly moved: MovedDraftHandOver
  private readonly mergedCache = new MergedOverlays()
  readonly savedToSession = new TextsSavedToSession({
    entryOf: (id) => this.entries.get(id),
    readSaved: (id) => this.readSaved(id),
    hooks: () => this.hooks,
    isReadByAllWindows: (id) => this.moved.isReadByAllWindows(id),
    onChanged: (id) => this.saveChanged(id),
    isFileUnread: () => this.file.isUnread,
    addEntry: (id, entry) => this.entries.set(id, entry)
  })

  constructor(
    debounceMs?: number,
    hasGroup?: (environmentId: string, worktreeId: string, groupId: string) => boolean
  ) {
    this.file = new PerServerJsonFile(
      REMOTE_SERVER_DESKTOP_OVERLAY_FILE_NAME,
      OVERLAY_VERSION,
      parsePersistedOverlayFile,
      debounceMs,
      addUnreadEntry
    )
    this.entries = this.file.entries
    this.moved = new MovedDraftHandOver({
      file: this.file,
      hooks: () => this.hooks,
      onChanged: (id) => this.mergedCache.delete(id)
    })
    this.tabSelection = new RemoteServerTabSelectionStore(debounceMs, hasGroup)
  }

  setDesktopRun(runId: string | undefined): void {
    this.file.runId = runId
  }

  async afterPatch(): Promise<void> {
    if (this.file.runId) {
      await Promise.all([this.file.flushPending(), this.tabSelection.flushPending()])
    }
  }

  initialize(profileDirectory: string, hooks: OverlayHooks = {}): void {
    this.checkOwners = Boolean(this.file.runId)
    this.hooks = hooks
    this.mergedCache.clear()
    this.moved.clear()
    this.file.initialize(profileDirectory, (environmentIds) => {
      this.mergedCache.clear()
      for (const id of environmentIds) {
        this.moved.noteLoaded(id)
      }
    })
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
      this.moved.saveAtOnce(environmentId)
    }
    delete existing?.isSessionNewer
    if (existing?.draftsInitialized) {
      return
    }
    const entry = existing ?? newOverlayEntry()
    migrateStoredSessionIntoOverlay(environmentId, entry, readStoredSession())
    this.entries.set(environmentId, entry)
    this.saveChanged(environmentId)
  }

  /** The server's list changed: these are the workspaces it names now. */
  noteListed(environmentId: string, listed: ListedLayouts): void {
    this.removedHere.noteListed(environmentId, listed)
    const entry = this.entries.get(environmentId)
    if (entry && markUnlistedTexts(entry, listed)) {
      this.saveChanged(environmentId)
    }
  }

  draftWorkspaceKeys = (environmentId: string): string[] =>
    draftWorkspaceKeys(this.entries.get(environmentId))

  /** Removed here, or gone for good: nothing else deletes what a workspace held. */
  removeWorkspaces(environmentId: string, removedWorktreeIds: readonly string[]): boolean {
    const entry = this.entries.get(environmentId)
    const entryChanged = entry ? removeWorkspacesFromOverlayEntry(entry, removedWorktreeIds) : false
    if (entryChanged) {
      this.saveChanged(environmentId)
    }
    const selectionChanged = this.tabSelection.removeWorkspaces(environmentId, removedWorktreeIds)
    if (selectionChanged) {
      this.mergedCache.delete(environmentId)
    }
    return entryChanged || selectionChanged
  }

  /** Apply an incremental per-window patch without overwriting sibling windows. */
  applyPatch(
    environmentId: string,
    windowKey: string,
    patch: BackendDesktopOverlayPatch,
    isWindowLive?: (key: string) => boolean,
    heldOutside?: OverlayHeldOutsideWindow
  ): boolean {
    if (isWindowLive) {
      this.releaseMissingWindows()
    }
    const { tabSelectionSet, workspacesRemoved = [], draftsRemovedHere, ...sent } = patch
    if (draftsRemovedHere?.length && sent.draftsRemove) {
      const own = this.entries.get(environmentId)?.byWindow[windowKey]?.drafts
      const independent = new Set(draftsRemovedHere)
      // Retrying or folding can leave only a sibling's unsaved text.
      sent.draftsRemove = sent.draftsRemove.filter((key) => own?.[key] || !independent.has(key))
    }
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

  private releaseMissingWindows(): void {
    if (!this.checkOwners || !this.file.isLoaded) {
      return
    }
    const live = new Set(this.liveWindowKeys())
    if (!live.size) {
      return
    }
    this.checkOwners = false
    const owners = new Set(
      [...this.entries.values()].flatMap((entry) => Object.keys(entry.byWindow))
    )
    for (const key of owners) {
      if (isWindowBucketKey(key) && !live.has(key)) {
        this.releaseClosedWindow(key)
      }
    }
  }

  /** A window closes before it can say that its last tab left with an unsaved text. */
  releaseClosedWindow(windowKey: string): void {
    for (const [environmentId, { byWindow }] of this.entries) {
      const draftsRemove = keepTextsOfClosedWindow(byWindow, windowKey, isWindowBucketKey)
      if (draftsRemove.length > 0) {
        const heldOutside = { draft: () => true }
        this.applyPatch(environmentId, windowKey, { draftsRemove }, undefined, heldOutside)
      }
      this.savedToSession.onWindowClosed(environmentId)
    }
    this.recoveredTexts.forgetWindow(windowKey)
    if (this.file.runId) {
      // A failed write already schedules its own retry.
      void this.file.flushPending().catch(() => {})
    }
  }

  private applyContentPatch(
    environmentId: string,
    windowKey: string,
    patch: Omit<PureClientDesktopOverlayPatch, 'tabSelectionSet' | 'workspacesRemoved'>,
    isWindowLive?: (key: string) => boolean,
    heldOutside?: OverlayHeldOutsideWindow
  ): boolean {
    this.file.markMutated(environmentId)
    const entry = this.entries.get(environmentId) ?? newOverlayEntry()
    this.entries.set(environmentId, entry)
    const moved = {
      isUnread: this.moved.isUnreadBy(environmentId, windowKey),
      isReloadPending: this.hooks.isMoveReloadPending?.() === true
    }
    const changed = applyContentPatchToEntry(
      environmentId,
      entry,
      windowKey,
      patch,
      this.recoveredTexts,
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

  /** Synchronous, and on disk when this returns; see MovedDraftHandOver. */
  stageMovedDrafts = (environmentId: string, moved: MovedDrafts): void =>
    this.moved.stage(environmentId, moved)

  addCommittedMoveDrafts = (environmentId: string, moved: CommittedMoveDrafts): void =>
    this.moved.addCommitted(environmentId, moved)

  /** Every id whose edits reached the windows of this host, or will at their next read. */
  handedOverMoves(environmentId: string): string[] {
    return handedOverMoves(this.entries.get(environmentId))
  }

  /** Whether a move's edits reached the windows of its host, or will at their next read. */
  isMoveHandedOver(environmentId: string, migrationId: string): boolean {
    return isMoveHandedOver(this.entries.get(environmentId), migrationId)
  }

  getMerged(environmentId: string): PureClientDesktopOverlay | null {
    this.releaseMissingWindows()
    const entry = this.entries.get(environmentId)
    const selection = this.tabSelection.get(environmentId)
    if (!entry && !selection) {
      this.mergedCache.delete(environmentId)
      return null
    }
    if (entry) {
      this.moved.releaseStaged(environmentId, entry)
    }
    // Until the first settle the saved session has the window's own text of a file, which keeps its tab.
    return entry && !entry.draftsInitialized
      ? mergeOverlayEntry(entry, selection, this.readSaved(environmentId) ?? undefined)
      : this.mergedCache.read(environmentId, entry, selection)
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
    this.moved.releaseStaged(environmentId, entry)
    this.moved.followSaved(environmentId, entry, saved)
    return mergeOverlayEntry(entry, this.tabSelection.get(environmentId), saved)
  }

  /** One key per file, also of the machine's own WSL hosts; reading them here does not count as a window reading them. */
  async listUnsavedFiles(environmentId: string): Promise<string[]> {
    await this.ready()
    return unsavedServerFileKeys(environmentId, this.entries, this.hooks)
  }

  listEnvironmentIds = (): string[] => [...this.entries.keys()]

  /** Before the settle: a kept text a window saved to its session can be discarded there from then on. */
  noteSavedSession = (
    environmentId: string,
    windowKey: string,
    carriedFiles: boolean
  ): Promise<void> => this.savedToSession.noteSaved(environmentId, windowKey, carriedFiles)

  private saveChanged(environmentId: string): void {
    this.mergedCache.delete(environmentId)
    this.file.markMutated(environmentId)
    this.file.scheduleSave()
  }

  private readSaved = (environmentId: string): WorkspaceSessionState | null | undefined =>
    this.hooks.readStoredSession?.(toRuntimeExecutionHostId(environmentId))

  private liveWindowKeys = (): readonly string[] => this.hooks.getLiveWindowKeys?.() ?? []

  /** Keeps the texts of a retired connection; returns those for the saved session, null when that is up to date. */
  retire(environmentId: string): PureClientDesktopOverlay['openFilesWithDrafts'] | null {
    this.removedHere.forget(environmentId)
    this.recoveredTexts.forgetServer(environmentId)
    this.mergedCache.delete(environmentId)
    this.tabSelection.remove(environmentId)
    const entry = this.entries.get(environmentId)
    if (this.savedToSession.retire(environmentId) || !entry?.draftsInitialized) {
      return null
    }
    this.saveChanged(environmentId)
    const texts = splitRetiredTexts(entry, this.liveWindowKeys(), [MAIN_WINDOW_KEY])
    this.noteRetiredTexts(environmentId)
    return texts
  }

  /** Until an open window reads them, nothing it types, saves or discards says anything about them. */
  private noteRetiredTexts(environmentId: string): void {
    const entry = this.entries.get(environmentId)
    if (entry && holdsRetiredTexts(entry)) {
      this.moved.noteSetAside(environmentId)
    }
  }

  /** Unsaved texts are on disk when this returns; throws when that failed. */
  flushOrThrow(): void {
    this.file.flushOrThrow()
  }

  remove(environmentId: string, keepsUnread = false): void {
    this.removedHere.forget(environmentId)
    this.recoveredTexts.forgetServer(environmentId)
    this.mergedCache.delete(environmentId)
    this.moved.forgetServer(environmentId)
    this.file.remove(environmentId, keepsUnread)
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
