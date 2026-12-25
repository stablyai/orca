// Unsaved texts kept for a server that went back to an older Orca, once windows save to its session again.

import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import {
  emptyOverlayBucket,
  isOverlayBucketEmpty,
  MIGRATED_WINDOW_KEY,
  orderedWindowKeys,
  type PersistedServerOverlay
} from './remote-server-desktop-overlay-parse'
import type { OverlayHooks } from './remote-server-layout-types'
import { followSavedSession } from './remote-server-moved-drafts'
import { splitRetiredTexts } from './remote-server-retired-texts'

/**
 * Windows save to the `saved` session again although this entry could not be handed back to it.
 * `savedBy` just did, so its texts are newest there; other open windows keep theirs here until they
 * save too, and the texts no open window shows stay beside the saved ones.
 */
function yieldToSavedSession(
  entry: PersistedServerOverlay,
  saved: WorkspaceSessionState,
  liveWindowKeys: readonly string[],
  savedBy?: string
): void {
  const { draftsInitialized } = entry
  const unsaved: PersistedServerOverlay['byWindow'] = {}
  const unshown = emptyOverlayBucket()
  for (const windowKey of orderedWindowKeys(entry.byWindow)) {
    const bucket = entry.byWindow[windowKey]!
    if (!liveWindowKeys.includes(windowKey)) {
      Object.assign(unshown.browserPages, bucket.browserPages)
      Object.assign(unshown.browserTabMeta, bucket.browserTabMeta)
    } else if (windowKey !== savedBy) {
      unsaved[windowKey] = bucket
      delete entry.byWindow[windowKey]
    }
  }
  splitRetiredTexts(entry, liveWindowKeys)
  for (const tabId of savedBy ? Object.keys(saved.browserPagesByWorkspace ?? {}) : []) {
    delete unshown.browserPages[tabId]
    delete unshown.browserTabMeta[tabId]
  }
  if (!isOverlayBucketEmpty(unshown)) {
    entry.byWindow[MIGRATED_WINDOW_KEY] = unshown
  }
  Object.assign(entry.byWindow, unsaved)
  // Once not initialized, the next read takes the texts from the saved session.
  entry.draftsInitialized = draftsInitialized && savedBy === undefined
  followSavedSession(entry, saved, false)
}

export class TextsSavedToSession {
  private readonly flushing = new Set<string>()

  constructor(
    private readonly overlay: {
      readonly entryOf: (environmentId: string) => PersistedServerOverlay | undefined
      readonly readSaved: (environmentId: string) => WorkspaceSessionState | null | undefined
      readonly hooks: () => OverlayHooks
      readonly onChanged: (environmentId: string) => void
    }
  ) {}

  /** `savedBy`: the window whose save carried its open files, null when it carried none. */
  async noteSaved(environmentId: string, savedBy: string | null): Promise<void> {
    const entry = this.overlay.entryOf(environmentId)
    if (savedBy !== null && this.holdsTextsOf(environmentId, savedBy)) {
      await this.letGo(environmentId, savedBy)
    } else if (
      entry &&
      !entry.draftsInitialized &&
      followSavedSession(entry, this.overlay.readSaved(environmentId), false)
    ) {
      this.overlay.onChanged(environmentId)
    }
  }

  private holdsTextsOf(environmentId: string, windowKey: string): boolean {
    const entry = this.overlay.entryOf(environmentId)
    return Boolean(
      this.overlay.hooks().savesToSession?.(environmentId) &&
      (entry?.draftsInitialized || entry?.byWindow[windowKey])
    )
  }

  /** `savedBy`: the window that saved to the session since the server went back; none did at first. */
  keepBeside(environmentId: string, savedBy?: string): void {
    const entry = this.overlay.entryOf(environmentId)
    const saved = this.overlay.readSaved(environmentId)
    if (entry && saved) {
      const liveWindowKeys = this.overlay.hooks().getLiveWindowKeys?.() ?? []
      yieldToSavedSession(entry, saved, liveWindowKeys, savedBy)
      this.overlay.onChanged(environmentId)
    }
  }

  /** Only once the saved session is on disk; when that failed, the window's next save tries again. */
  private async letGo(environmentId: string, savedBy: string): Promise<void> {
    const key = `${environmentId} ${savedBy}`
    if (this.flushing.has(key)) {
      return
    }
    this.flushing.add(key)
    try {
      await this.overlay.hooks().flushStoredSessions?.()
      if (this.holdsTextsOf(environmentId, savedBy)) {
        this.keepBeside(environmentId, savedBy)
      }
    } catch (error) {
      console.warn('[desktop-overlay] the saved session did not reach the disk:', error)
    } finally {
      this.flushing.delete(key)
    }
  }
}
