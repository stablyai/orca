// Unsaved edits a project move carries to a paired server, kept in overlay buckets of their own.

import {
  pureClientDraftTabKey,
  type PureClientDesktopOverlay
} from '../../../shared/workspace-session/pure-client-desktop-overlay'
import {
  foldRepeatedEditorFile,
  holdsUnsavedText,
  unsavedDraftFiles,
  withUnsavedTexts
} from '../../../shared/workspace-session/repeated-editor-files'
import type {
  PersistedOpenFile,
  WorkspaceSessionState
} from '../../../shared/workspace-session/workspace-session-state-types'
import {
  emptyOverlayBucket,
  isOverlayBucketEmpty,
  isStagedDraftsKey,
  MOVED_KEY_PREFIX,
  sameOverlayDraft,
  STAGED_KEY_PREFIX,
  type PersistedServerOverlay,
  type WindowOverlayBucket
} from './remote-server-desktop-overlay-parse'
import { withoutTexts } from './remote-server-draft-origins'

/** Moved edits the server's saved session holds too: before the first settle its text is the truth. */
const SAVED_KEY_PREFIX = `${MOVED_KEY_PREFIX}saved:`

/** A move's edits as they are now, by server workspace; null while its windows may not read them. */
export type ReadMovedDrafts = (migrationId: string) => MovedDrafts['drafts'] | null | 'put-back'

/** Edits of a move that already committed. */
export type CommittedMoveDrafts = Pick<MovedDrafts, 'migrationId' | 'drafts'> & {
  /** The open windows do not show the edits, so only a restart does. */
  hiddenFromWindows: boolean
  /** Recorded with the move, so a copy of a text left in the old session is known. */
  textIds?: readonly string[]
}

export type MovedDrafts = {
  migrationId: string
  /** By the workspace's id on the server; a file listed without unsaved text was saved since. */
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
      const next = withUnsavedTexts(file, drafts[tabKey]?.strandedDrafts ?? [])
      if (holdsUnsavedText(next)) {
        drafts[tabKey] = next
      } else {
        delete drafts[tabKey]
      }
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

/** Every id whose edits reached the windows of a host, or will at their next read. */
export function handedOverMoves(entry: PersistedServerOverlay | undefined): string[] {
  const staged = Object.keys(entry?.byWindow ?? {}).flatMap((key) =>
    key.startsWith(STAGED_KEY_PREFIX) ? [key.slice(STAGED_KEY_PREFIX.length)] : []
  )
  return [...(entry?.movesWithEditsHandled ?? []), ...staged]
}

/** Whether a move's edits reached the windows of its host, or will at their next read. */
export function isMoveHandedOver(
  entry: PersistedServerOverlay | undefined,
  migrationId: string
): boolean {
  return Boolean(
    entry?.movesWithEditsHandled?.includes(migrationId) ||
    entry?.byWindow[`${STAGED_KEY_PREFIX}${migrationId}`]
  )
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
    if (!migrationId || !latest) {
      continue
    }
    delete entry.byWindow[key]
    changed = true
    if (latest === 'put-back') {
      continue
    }
    entry.movesWithEditsHandled = [...(entry.movesWithEditsHandled ?? []), migrationId]
    const released = withNewerDrafts(bucket, latest)
    if (!isOverlayBucketEmpty(released)) {
      entry.byWindow[`${MOVED_KEY_PREFIX}${migrationId}`] = released
    }
  }
  return changed
}

/** No tab names this path, so the text is recovered as a copy of its own and never fills the file's tab. */
const pathWithoutTab = (filePath: string): string =>
  filePath.replace(/([\\/])([^\\/]+)$/, '$1.orca-moved-edit$1$2')

/**
 * A window that never read the moved edits saved or discarded its own edit of such a file: the moved
 * text is older than that decision, but no one has seen it yet.
 */
export function setMovedDraftsApart(
  entry: PersistedServerOverlay,
  windowKey: string,
  endedTabKeys: readonly string[] = []
): void {
  const ended = endedTabKeys.filter((tabKey) => tabKey in (entry.byWindow[windowKey]?.drafts ?? {}))
  for (const [key, { drafts }] of Object.entries(entry.byWindow)) {
    for (const tabKey of isMovedDraftsKey(key) ? ended : []) {
      const file = drafts[tabKey]
      if (file) {
        delete drafts[tabKey]
        const apart = { ...file, filePath: pathWithoutTab(file.filePath) }
        const apartKey = pureClientDraftTabKey(apart.worktreeId, apart.filePath)
        const held = drafts[apartKey]
        drafts[apartKey] = held ? foldRepeatedEditorFile(held, apart) : apart
      }
    }
  }
}

/** A window that sends a kept text shows it, so that copy ends with the window's own. */
export function dropShownMovedDrafts(
  entry: PersistedServerOverlay,
  sent: Readonly<Record<string, PersistedOpenFile>> = {}
): void {
  for (const [key, bucket] of Object.entries(entry.byWindow)) {
    for (const [tabKey, file] of isMovedDraftsKey(key) ? Object.entries(sent) : []) {
      const held = bucket.drafts[tabKey]
      const shown = new Set(textsOf(file).flatMap((text) => text ?? []))
      const rest = held && withoutTexts(held, shown, false)
      if (rest) {
        bucket.drafts[tabKey] = rest
      } else {
        delete bucket.drafts[tabKey]
      }
    }
    if (isMovedDraftsKey(key) && isOverlayBucketEmpty(bucket)) {
      delete entry.byWindow[key]
    }
  }
}

/** Hands over the edits of a move that already committed, once. Returns how to take that back. */
export function addCommittedMoveDrafts(
  entry: PersistedServerOverlay,
  { migrationId, drafts, hiddenFromWindows, textIds = [] }: CommittedMoveDrafts
): { takeBack: () => void; holdsEdits: boolean } | null {
  const handled = entry.movesWithEditsHandled
  if (handled?.includes(migrationId)) {
    return null
  }
  const key = `${MOVED_KEY_PREFIX}${migrationId}`
  entry.movesWithEditsHandled = [...new Set([...(handled ?? []), migrationId, ...textIds])]
  // Before a window settled on the server, its saved session hands over the edits windows show already.
  const added =
    entry.draftsInitialized || hiddenFromWindows
      ? withNewerDrafts(emptyOverlayBucket(), drafts)
      : emptyOverlayBucket()
  const holdsEdits = !isOverlayBucketEmpty(added)
  if (holdsEdits) {
    entry.byWindow[key] = added
  }
  const takeBack = (): void => {
    entry.movesWithEditsHandled = handled
    delete entry.byWindow[key]
  }
  return { takeBack, holdsEdits }
}

/** The unsaved texts a saved session holds for a draft's file, as one record of it. */
export function savedDraftOf(
  saved: WorkspaceSessionState | null | undefined,
  { worktreeId, filePath, runtimeEnvironmentId }: PersistedOpenFile
): PersistedOpenFile | undefined {
  const rows = (saved?.openFilesByWorktree?.[worktreeId] ?? []).filter(
    (file) => file.filePath === filePath
  )
  return unsavedDraftFiles(rows)
    .map((file) => ({ ...file, worktreeId, runtimeEnvironmentId }))
    .reduce<PersistedOpenFile | undefined>(
      (held, file) => (held ? foldRepeatedEditorFile(held, file) : file),
      undefined
    )
}

export const textsOf = (file: PersistedOpenFile | undefined): (string | undefined)[] =>
  file ? unsavedDraftFiles([file]).map((text) => text.dirtyDraftContent) : []

export const followsSavedSession = (entry: PersistedServerOverlay): boolean =>
  Object.keys(entry.byWindow).some((key) => key.startsWith(SAVED_KEY_PREFIX))

/**
 * Until the first settle windows save edits to the server's saved session, not here. So a moved edit
 * it once held takes its text from there, and goes when it was discarded there. `settled`: for the
 * last time, since windows save here from then on.
 */
export function followSavedSession(
  entry: PersistedServerOverlay,
  saved: WorkspaceSessionState | null | undefined,
  settled: boolean
): boolean {
  let changed = false
  for (const [key, bucket] of Object.entries(entry.byWindow)) {
    if (!isMovedDraftsKey(key)) {
      continue
    }
    const followed = key.startsWith(SAVED_KEY_PREFIX)
    const migrationId = key.slice((followed ? SAVED_KEY_PREFIX : MOVED_KEY_PREFIX).length)
    const targetKey = `${settled ? MOVED_KEY_PREFIX : SAVED_KEY_PREFIX}${migrationId}`
    for (const [tabKey, file] of Object.entries(bucket.drafts)) {
      const savedDraft = savedDraftOf(saved, file)
      const savedTexts = textsOf(savedDraft)
      if (!followed && (settled || !textsOf(file).every((text) => savedTexts.includes(text)))) {
        continue
      }
      // A saved session that no longer names the workspace says nothing about its files.
      const isNamed = Boolean((saved?.unifiedTabs ?? saved?.tabGroups)?.[file.worktreeId])
      const isDiscarded = !savedDraft && isNamed
      if (key === targetKey && savedDraft && sameOverlayDraft(file, savedDraft)) {
        continue
      }
      if (key === targetKey && !savedDraft && !isDiscarded) {
        continue
      }
      changed = true
      delete bucket.drafts[tabKey]
      if (!isDiscarded) {
        const target = (entry.byWindow[targetKey] ??= emptyOverlayBucket())
        const next = savedDraft ?? file
        const other = key === targetKey ? undefined : target.drafts[tabKey]
        target.drafts[tabKey] = other ? foldRepeatedEditorFile(next, other) : next
      }
    }
    if (isOverlayBucketEmpty(bucket)) {
      delete entry.byWindow[key]
    }
  }
  return changed
}

/**
 * A draft already on the server's side keeps its tab; a different moved text travels on it. `saved`:
 * the session windows still save to, before the first settle.
 */
export function mergeMovedDrafts(
  entry: PersistedServerOverlay,
  draftsByKey: Map<string, PersistedOpenFile>,
  saved?: WorkspaceSessionState
): void {
  for (const [key, bucket] of Object.entries(entry.byWindow)) {
    if (!isMovedDraftsKey(key)) {
      continue
    }
    for (const [tabKey, file] of Object.entries(bucket.drafts)) {
      const held = draftsByKey.get(tabKey) ?? savedDraftOf(saved, file)
      const merged = held ? foldRepeatedEditorFile(held, file) : file
      draftsByKey.set(tabKey, { ...merged, fromProjectMove: true })
    }
  }
}
