// Hands the unsaved texts of moved projects to the windows of a paired server, and follows which windows read them.

import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import type { PerServerJsonFile } from './per-server-json-file'
import {
  isOverlayEntryEmpty,
  newOverlayEntry,
  type PersistedServerOverlay
} from './remote-server-desktop-overlay-parse'
import type { OverlayHooks } from './remote-server-layout-types'
import {
  addCommittedMoveDrafts,
  followSavedSession,
  releaseStagedDrafts,
  stageMovedDrafts,
  type CommittedMoveDrafts,
  type MovedDrafts
} from './remote-server-moved-drafts'
import {
  holdsTextsTypedSince,
  newOlderSessionDrafts,
  foundTextIds,
  movedTextIds
} from './remote-server-older-session-drafts'
import { UnreadMovedDrafts } from './remote-server-unread-moved-drafts'

export class MovedDraftHandOver {
  private readonly unread = new UnreadMovedDrafts()
  private readonly setAside = new UnreadMovedDrafts()

  constructor(
    private readonly overlay: {
      readonly file: PerServerJsonFile<PersistedServerOverlay>
      readonly hooks: () => OverlayHooks
      readonly onChanged: (environmentId: string) => void
    }
  ) {}

  /**
   * On disk when this returns; throws, with nothing newly staged, when that failed. Synchronous: the move
   * asks for its commit right after, with nothing awaited in between.
   */
  stage(environmentId: string, moved: MovedDrafts): void {
    const { file, hooks } = this.overlay
    // An entry made before the load would replace the drafts saved on disk.
    file.assertLoaded()
    file.markMutated(environmentId)
    const entry = file.entries.get(environmentId) ?? newOverlayEntry()
    // An earlier move's edits no window has read yet; this one must not replace them.
    releaseStagedDrafts(entry, hooks().readMovedDrafts ?? (() => null))
    this.write(environmentId, entry, stageMovedDrafts(entry, moved))
  }

  /** After the store is ready, for a move that already committed. On disk when this returns; throws otherwise. */
  addCommitted(environmentId: string, moved: CommittedMoveDrafts): void {
    const { file, hooks } = this.overlay
    const entry = file.entries.get(environmentId) ?? newOverlayEntry()
    const added = addCommittedMoveDrafts(entry, {
      textIds: movedTextIds(moved),
      ...moved
    })
    if (!added) {
      return
    }
    file.markMutated(environmentId)
    this.write(environmentId, entry, added.takeBack)
    if (added.holdsEdits) {
      this.unread.arrived(environmentId, hooks().getLiveWindowKeys?.() ?? [])
    }
  }

  /**
   * What an older Orca typed in a moved project's old session. On disk when this returns; throws otherwise.
   * `wasUsed`: it surely was opened there. Otherwise the texts can be the moved ones, long saved or discarded.
   */
  addFromOlderSession(
    environmentId: string,
    old: Pick<CommittedMoveDrafts, 'migrationId' | 'drafts'> & { wasUsed: boolean }
  ): void {
    const entry = this.overlay.file.entries.get(environmentId) ?? newOverlayEntry()
    if (!old.wasUsed && !holdsTextsTypedSince(entry, old)) {
      this.addCommitted(environmentId, {
        migrationId: `older-session:${old.migrationId}`,
        drafts: {},
        hiddenFromWindows: true,
        textIds: foundTextIds(old)
      })
      return
    }
    const added = newOlderSessionDrafts(entry, old.drafts, old.wasUsed)
    if (added) {
      this.addCommitted(environmentId, {
        migrationId: `older-session:${added.textIds[0]}`,
        drafts: added.drafts,
        hiddenFromWindows: true,
        textIds: added.textIds
      })
    }
  }

  private write(environmentId: string, entry: PersistedServerOverlay, takeBack: () => void): void {
    const { file, onChanged } = this.overlay
    onChanged(environmentId)
    if (isOverlayEntryEmpty(entry)) {
      file.entries.delete(environmentId)
    } else {
      file.entries.set(environmentId, entry)
    }
    try {
      file.flushOrThrow()
    } catch (error) {
      takeBack()
      throw error
    }
  }

  releaseStaged(environmentId: string, entry: PersistedServerOverlay): void {
    const { readMovedDrafts } = this.overlay.hooks()
    if (readMovedDrafts && releaseStagedDrafts(entry, readMovedDrafts)) {
      this.saveAtOnce(environmentId)
    }
  }

  /** Kept over a Disconnect while windows are open: none of them reads these texts before it starts again. */
  noteSetAside(environmentId: string): void {
    this.setAside.arrived(environmentId, this.overlay.hooks().getLiveWindowKeys?.() ?? [])
  }

  isUnreadBy = (environmentId: string, windowKey: string): boolean =>
    this.unread.isUnreadBy(environmentId, windowKey) ||
    this.setAside.isUnreadBy(environmentId, windowKey)

  isReadByAllWindows = (environmentId: string): boolean =>
    !this.overlay
      .hooks()
      .getLiveWindowKeys?.()
      .some((windowKey) => this.unread.isUnreadBy(environmentId, windowKey))

  /** `saved`: the session windows save to before they settle on the server; a discard there counts from now on. */
  noteWindowRead(environmentId: string, windowKey: string, saved?: WorkspaceSessionState): void {
    const entry = this.overlay.file.entries.get(environmentId)
    this.setAside.noteRead(environmentId, windowKey)
    const isFirstRead = this.unread.noteRead(environmentId, windowKey)
    if (isFirstRead && saved && entry && !entry.draftsInitialized) {
      this.followSaved(environmentId, entry, saved)
    }
  }

  followSaved(
    environmentId: string,
    entry: PersistedServerOverlay,
    saved: WorkspaceSessionState
  ): void {
    if (this.isReadByAllWindows(environmentId) && followSavedSession(entry, saved, false)) {
      this.saveAtOnce(environmentId)
    }
  }

  /** A crash within the usual delay would bring back an edit discarded since. */
  saveAtOnce(environmentId: string): void {
    const { file, onChanged } = this.overlay
    onChanged(environmentId)
    file.markMutated(environmentId)
    try {
      file.flushOrThrow()
    } catch {
      file.scheduleSave()
    }
  }

  forgetServer(environmentId: string): void {
    this.unread.remove(environmentId)
    this.setAside.remove(environmentId)
  }

  clear(): void {
    this.unread.clear()
    this.setAside.clear()
  }
}
