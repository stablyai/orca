// Unsaved texts kept for a server that went back to an older Orca, once windows save to its session again.

import { MAIN_WINDOW_KEY } from '../../../shared/window-ownership/window-claims'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import {
  emptyOverlayBucket,
  isOverlayBucketEmpty,
  MIGRATED_WINDOW_KEY,
  newOverlayEntry,
  orderedWindowKeys,
  type PersistedServerOverlay
} from './remote-server-desktop-overlay-parse'
import type { OverlayHooks } from './remote-server-layout-types'
import { followSavedSession, savedDraftOf } from './remote-server-moved-drafts'
import { splitRetiredTexts } from './remote-server-retired-texts'

/**
 * Windows save to the `saved` session again although this entry could not be handed back to it.
 * What the `savedBy` windows showed is newest there; other open windows keep theirs here until they
 * save too, and the texts no open window shows stay beside the saved ones.
 */
function yieldToSavedSession(
  entry: PersistedServerOverlay,
  saved: WorkspaceSessionState,
  liveWindowKeys: readonly string[],
  savedBy: ReadonlySet<string>
): void {
  const { draftsInitialized } = entry
  const unsaved: PersistedServerOverlay['byWindow'] = {}
  const unshown = emptyOverlayBucket()
  for (const windowKey of orderedWindowKeys(entry.byWindow)) {
    const bucket = entry.byWindow[windowKey]!
    if (!liveWindowKeys.includes(windowKey)) {
      Object.assign(unshown.browserPages, bucket.browserPages)
      Object.assign(unshown.browserTabMeta, bucket.browserTabMeta)
    } else if (!savedBy.has(windowKey)) {
      unsaved[windowKey] = bucket
      delete entry.byWindow[windowKey]
    } else if (windowKey !== MAIN_WINDOW_KEY) {
      // One the session lacks may have been replaced by the main window's save, so it stays.
      for (const [tabKey, file] of Object.entries(bucket.drafts)) {
        if (savedDraftOf(saved, file)) {
          delete bucket.drafts[tabKey]
        }
      }
    }
  }
  splitRetiredTexts(entry, liveWindowKeys, [MAIN_WINDOW_KEY])
  for (const tabId of savedBy.size > 0 ? Object.keys(saved.browserPagesByWorkspace ?? {}) : []) {
    delete unshown.browserPages[tabId]
    delete unshown.browserTabMeta[tabId]
  }
  if (!isOverlayBucketEmpty(unshown)) {
    entry.byWindow[MIGRATED_WINDOW_KEY] = unshown
  }
  Object.assign(entry.byWindow, unsaved)
  // Once not initialized, the next read takes the texts from the saved session.
  entry.draftsInitialized = draftsInitialized && savedBy.size === 0
}

export class TextsSavedToSession {
  private readonly flushing = new Set<string>()
  /** Per server, the windows that saved to its session since it went back to an older Orca. */
  private readonly savedBy = new Map<string, ReadonlySet<string>>()
  /** Per server, what other windows saved there: the main window's first save can still replace it. */
  private readonly copies = new Map<string, PersistedServerOverlay['byWindow']>()

  constructor(
    private readonly overlay: {
      readonly entryOf: (environmentId: string) => PersistedServerOverlay | undefined
      readonly readSaved: (environmentId: string) => WorkspaceSessionState | null | undefined
      readonly hooks: () => OverlayHooks
      /** Until every window read a moved text, one missing from the session was not discarded. */
      readonly isReadByAllWindows: (environmentId: string) => boolean
      readonly onChanged: (environmentId: string) => void
      readonly isFileUnread: () => boolean
      readonly addEntry: (environmentId: string, entry: PersistedServerOverlay) => void
    }
  ) {}

  private savesToSession = (environmentId: string): boolean =>
    this.overlay.hooks().savesToSession?.(environmentId) === true

  private liveWindowKeys = (): readonly string[] => this.overlay.hooks().getLiveWindowKeys?.() ?? []

  async noteSaved(environmentId: string, windowKey: string, carriedFiles: boolean): Promise<void> {
    const entry = this.overlay.entryOf(environmentId)
    if (carriedFiles && this.savesToSession(environmentId)) {
      const before = this.savedBy.get(environmentId) ?? []
      this.savedBy.set(environmentId, new Set([...before, windowKey]))
      this.noteSessionNewer(environmentId)
      if (windowKey === MAIN_WINDOW_KEY) {
        this.putCopiesBack(environmentId)
      } else {
        this.followCopies(environmentId)
      }
    }
    if (this.holdsSavedTexts(environmentId)) {
      await this.letGo(environmentId)
    } else if (
      // The main window may still replace what another one saved without ever having had its text.
      windowKey === MAIN_WINDOW_KEY &&
      entry &&
      !entry.draftsInitialized &&
      this.overlay.isReadByAllWindows(environmentId) &&
      followSavedSession(entry, this.overlay.readSaved(environmentId), false)
    ) {
      this.overlay.onChanged(environmentId)
    }
  }

  noteSessionNewer(environmentId: string): void {
    const entry = this.overlay.entryOf(environmentId) ?? newOverlayEntry()
    if (this.overlay.isFileUnread() && !entry.isSessionNewer) {
      entry.isSessionNewer = true
      this.overlay.addEntry(environmentId, entry)
      this.overlay.onChanged(environmentId)
    }
  }

  /** The main window may never save here: it does not while it has no file open on the server. */
  private waitsForMain = (savedBy: ReadonlySet<string>): boolean =>
    !savedBy.has(MAIN_WINDOW_KEY) && this.liveWindowKeys().includes(MAIN_WINDOW_KEY)

  private copyTexts(environmentId: string, savedBy: ReadonlySet<string>): void {
    const { byWindow } = this.overlay.entryOf(environmentId) ?? newOverlayEntry()
    const copies = this.copies.get(environmentId) ?? {}
    for (const windowKey of savedBy) {
      const copy = (copies[windowKey] ??= emptyOverlayBucket())
      Object.assign(copy.drafts, byWindow[windowKey]?.drafts)
    }
    this.copies.set(environmentId, copies)
  }

  /** Until the main window saved, a text missing from the session was discarded by its own window. */
  private followCopies(environmentId: string): void {
    const saved = this.overlay.readSaved(environmentId)
    for (const { drafts } of Object.values(this.copies.get(environmentId) ?? {})) {
      for (const [tabKey, file] of Object.entries(drafts)) {
        const savedDraft = savedDraftOf(saved, file)
        if (savedDraft) {
          drafts[tabKey] = savedDraft
        } else {
          delete drafts[tabKey]
        }
      }
    }
  }

  /** Letting go then keeps those the main window's save left out. */
  private putCopiesBack(environmentId: string): void {
    const entry = this.overlay.entryOf(environmentId)
    for (const [windowKey, { drafts }] of Object.entries(this.copies.get(environmentId) ?? {})) {
      if (entry) {
        const bucket = (entry.byWindow[windowKey] ??= emptyOverlayBucket())
        bucket.drafts = { ...drafts, ...bucket.drafts }
      }
    }
    if (this.copies.delete(environmentId)) {
      this.overlay.onChanged(environmentId)
    }
  }

  private holdsSavedTexts(environmentId: string): boolean {
    const entry = this.overlay.entryOf(environmentId)
    const savedBy = this.savedBy.get(environmentId)
    if (!entry || !savedBy || !this.savesToSession(environmentId)) {
      return false
    }
    return entry.draftsInitialized || [...savedBy].some((windowKey) => entry.byWindow[windowKey])
  }

  /** The server's tabs could not be handed back: no window saved to its session yet. */
  onKept(environmentId: string): void {
    this.savedBy.delete(environmentId)
    this.copies.delete(environmentId)
    this.keepBeside(environmentId, new Set())
  }

  onWindowClosed(environmentId: string): void {
    if (this.savesToSession(environmentId)) {
      this.keepBeside(environmentId, new Set())
    }
  }

  private keepBeside(environmentId: string, savedBy: ReadonlySet<string>): void {
    const entry = this.overlay.entryOf(environmentId)
    const saved = this.overlay.readSaved(environmentId)
    if (entry && saved) {
      yieldToSavedSession(entry, saved, this.liveWindowKeys(), savedBy)
      if (this.overlay.isReadByAllWindows(environmentId)) {
        followSavedSession(entry, saved, false)
      }
      this.overlay.onChanged(environmentId)
    }
  }

  /** Only once the saved session is on disk; when that failed, the next save tries again. */
  private async letGo(environmentId: string): Promise<void> {
    const savedBy = this.savedBy.get(environmentId)
    if (!savedBy || this.flushing.has(environmentId)) {
      return
    }
    this.flushing.add(environmentId)
    try {
      await this.overlay.hooks().flushStoredSessions?.()
      if (this.holdsSavedTexts(environmentId)) {
        if (this.waitsForMain(savedBy)) {
          this.copyTexts(environmentId, savedBy)
          this.followCopies(environmentId)
        }
        this.keepBeside(environmentId, savedBy)
      }
    } catch (error) {
      console.warn('[desktop-overlay] the saved session did not reach the disk:', error)
      return
    } finally {
      this.flushing.delete(environmentId)
    }
    if (this.savedBy.get(environmentId) !== savedBy && this.holdsSavedTexts(environmentId)) {
      await this.letGo(environmentId)
    }
  }

  /** Whether windows save to the session, which then stays as it is; texts not saved there stay here. */
  retire(environmentId: string): boolean {
    this.savedBy.delete(environmentId)
    this.copies.delete(environmentId)
    if (!this.savesToSession(environmentId)) {
      return false
    }
    const entry = this.overlay.entryOf(environmentId)
    if (entry) {
      splitRetiredTexts(entry, this.liveWindowKeys(), [])
      this.overlay.onChanged(environmentId)
    }
    return true
  }
}
