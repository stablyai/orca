// Unsaved edits a project move carries to a paired server, kept in overlay buckets of their own.

import {
  pureClientDraftTabKey,
  type PureClientDesktopOverlay
} from '../../../shared/workspace-session/pure-client-desktop-overlay'
import {
  foldRepeatedEditorFile,
  withUnsavedTexts
} from '../../../shared/workspace-session/repeated-editor-files'
import type { PersistedOpenFile } from '../../../shared/workspace-session/workspace-session-state-types'
import {
  emptyOverlayBucket,
  isOverlayBucketEmpty,
  isStagedDraftsKey,
  STAGED_KEY_PREFIX,
  type PersistedServerOverlay
} from './remote-server-desktop-overlay-parse'

const MOVED_KEY_PREFIX = '__moved__:'

/** A move's edits as they are now, by server workspace; null until its windows may read them. */
export type ReadMovedDrafts = (migrationId: string) => MovedDrafts['drafts'] | null

export type MovedDrafts = {
  migrationId: string
  /** By the workspace's id on the server. */
  drafts: NonNullable<PureClientDesktopOverlay['openFilesWithDrafts']>
  isMovedWorkspace: (worktreeId: string) => boolean
}

export const isMovedDraftsKey = (windowKey: string): boolean =>
  windowKey.startsWith(MOVED_KEY_PREFIX)

export function stageMovedDrafts(entry: PersistedServerOverlay, moved: MovedDrafts): void {
  for (const [key, bucket] of Object.entries(entry.byWindow)) {
    if (isStagedDraftsKey(key)) {
      delete entry.byWindow[key]
    } else if (isMovedDraftsKey(key)) {
      // The project was taken back since, so this computer's newer text replaces what it carried.
      for (const [tabKey, file] of Object.entries(bucket.drafts)) {
        if (moved.isMovedWorkspace(file.worktreeId)) {
          delete bucket.drafts[tabKey]
        }
      }
      if (isOverlayBucketEmpty(bucket)) {
        delete entry.byWindow[key]
      }
    }
  }
  const staged = emptyOverlayBucket()
  for (const [worktreeId, files] of Object.entries(moved.drafts)) {
    for (const file of files) {
      staged.drafts[pureClientDraftTabKey(worktreeId, file.filePath)] = file
    }
  }
  // Also with nothing unsaved yet: text typed while the commit is out is taken up on release.
  entry.byWindow[`${STAGED_KEY_PREFIX}${moved.migrationId}`] = staged
}

export function unstageMovedDrafts(entry: PersistedServerOverlay, migrationId: string): void {
  delete entry.byWindow[`${STAGED_KEY_PREFIX}${migrationId}`]
}

/**
 * Hands a move's edits to the windows, once: a discarded edit has no copy to come back from. An edit
 * missing from the latest ones stays: a window that does not list a file says nothing about it.
 */
export function releaseStagedDrafts(
  entry: PersistedServerOverlay,
  readMovedDrafts: ReadMovedDrafts
): boolean {
  let changed = false
  for (const [key, bucket] of Object.entries(entry.byWindow)) {
    const migrationId = isStagedDraftsKey(key) ? key.slice(STAGED_KEY_PREFIX.length) : null
    const latest = migrationId ? readMovedDrafts(migrationId) : null
    if (!latest) {
      continue
    }
    for (const [worktreeId, files] of Object.entries(latest)) {
      for (const file of files) {
        const tabKey = pureClientDraftTabKey(worktreeId, file.filePath)
        // Typed on since: the newer text replaces the staged one, whose further texts stay.
        bucket.drafts[tabKey] = withUnsavedTexts(file, bucket.drafts[tabKey]?.strandedDrafts ?? [])
      }
    }
    delete entry.byWindow[key]
    if (!isOverlayBucketEmpty(bucket)) {
      entry.byWindow[`${MOVED_KEY_PREFIX}${migrationId}`] = bucket
    }
    changed = true
  }
  return changed
}

/** A draft already on the server's side keeps its tab; a different moved text travels on it. */
export function mergeMovedDrafts(
  entry: PersistedServerOverlay,
  draftsByKey: Map<string, PersistedOpenFile>
): void {
  for (const [key, bucket] of Object.entries(entry.byWindow)) {
    if (!isMovedDraftsKey(key)) {
      continue
    }
    for (const [tabKey, file] of Object.entries(bucket.drafts)) {
      const held = draftsByKey.get(tabKey)
      draftsByKey.set(tabKey, held ? foldRepeatedEditorFile(held, file) : file)
    }
  }
}
