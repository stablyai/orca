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
  type PersistedServerOverlay,
  type WindowOverlayBucket
} from './remote-server-desktop-overlay-parse'

const MOVED_KEY_PREFIX = '__moved__:'

/** A move's edits as they are now, by server workspace; null while its windows may not read them. */
export type ReadMovedDrafts = (migrationId: string) => MovedDrafts['drafts'] | null | 'put-back'

export type MovedDrafts = {
  migrationId: string
  /** By the workspace's id on the server. */
  drafts: NonNullable<PureClientDesktopOverlay['openFilesWithDrafts']>
  isMovedWorkspace: (worktreeId: string) => boolean
}

export const isMovedDraftsKey = (windowKey: string): boolean =>
  windowKey.startsWith(MOVED_KEY_PREFIX)

/**
 * Lays newer texts over a move's staged ones. The further texts of a file stay, and so does an edit
 * missing from the newer ones: a window that does not list a file says nothing about it.
 */
function withNewerDrafts(
  staged: WindowOverlayBucket,
  newer: MovedDrafts['drafts']
): WindowOverlayBucket {
  const drafts = { ...staged.drafts }
  for (const [worktreeId, files] of Object.entries(newer)) {
    for (const file of files) {
      const tabKey = pureClientDraftTabKey(worktreeId, file.filePath)
      drafts[tabKey] = withUnsavedTexts(file, drafts[tabKey]?.strandedDrafts ?? [])
    }
  }
  return { ...staged, drafts }
}

/** Repeatable until the edits are handed over. Returns how to take this staging back. */
export function stageMovedDrafts(entry: PersistedServerOverlay, moved: MovedDrafts): () => void {
  for (const [key, bucket] of Object.entries(entry.byWindow)) {
    if (isMovedDraftsKey(key)) {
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
  const stagedKey = `${STAGED_KEY_PREFIX}${moved.migrationId}`
  const before = entry.byWindow[stagedKey]
  // Also with nothing unsaved yet: text typed while the commit is out is taken up on release.
  entry.byWindow[stagedKey] = withNewerDrafts(before ?? emptyOverlayBucket(), moved.drafts)
  return () => {
    if (before) {
      entry.byWindow[stagedKey] = before
    } else {
      delete entry.byWindow[stagedKey]
    }
  }
}

/**
 * Hands a move's edits to the windows, once: a discarded edit has no copy to come back from. Those of
 * a move that was put back go: this computer's own windows still hold them.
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
    delete entry.byWindow[key]
    changed = true
    const released = latest === 'put-back' ? null : withNewerDrafts(bucket, latest)
    if (released && !isOverlayBucketEmpty(released)) {
      entry.byWindow[`${MOVED_KEY_PREFIX}${migrationId}`] = released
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
