// Unsaved edits a project move carries to a paired server, kept in overlay buckets of their own.

import {
  pureClientDraftTabKey,
  type PureClientDesktopOverlay
} from '../../../shared/workspace-session/pure-client-desktop-overlay'
import { foldRepeatedEditorFile } from '../../../shared/workspace-session/repeated-editor-files'
import type { PersistedOpenFile } from '../../../shared/workspace-session/workspace-session-state-types'
import {
  emptyOverlayBucket,
  isOverlayBucketEmpty,
  type PersistedServerOverlay
} from './remote-server-desktop-overlay-parse'

// "_" sorts before every window key: builds that merge by key order let a window's own draft win.
const STAGED_KEY_PREFIX = '__moving__:'
const MOVED_KEY_PREFIX = '__moved__:'

export type MovedDrafts = {
  migrationId: string
  /** By the workspace's id on the server. */
  drafts: NonNullable<PureClientDesktopOverlay['openFilesWithDrafts']>
  isMovedWorkspace: (worktreeId: string) => boolean
}

/** Staged edits belong to a move that may still be undone: no window reads or clears them. */
export const isStagedDraftsKey = (windowKey: string): boolean =>
  windowKey.startsWith(STAGED_KEY_PREFIX)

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
  if (!isOverlayBucketEmpty(staged)) {
    entry.byWindow[`${STAGED_KEY_PREFIX}${moved.migrationId}`] = staged
  }
}

export function unstageMovedDrafts(entry: PersistedServerOverlay, migrationId: string): void {
  delete entry.byWindow[`${STAGED_KEY_PREFIX}${migrationId}`]
}

/** Hands a committed move's edits to the windows, once: a discarded edit has no copy to come back from. */
export function releaseStagedDrafts(
  entry: PersistedServerOverlay,
  isMoveCommitted: (migrationId: string) => boolean
): boolean {
  let changed = false
  for (const [key, bucket] of Object.entries(entry.byWindow)) {
    const migrationId = isStagedDraftsKey(key) ? key.slice(STAGED_KEY_PREFIX.length) : null
    if (migrationId && isMoveCommitted(migrationId)) {
      delete entry.byWindow[key]
      entry.byWindow[`${MOVED_KEY_PREFIX}${migrationId}`] = bucket
      changed = true
    }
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
