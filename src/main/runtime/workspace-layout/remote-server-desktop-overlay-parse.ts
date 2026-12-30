// Parsing and structural equality helpers for RemoteServerDesktopOverlayStore.

import { structuralValuesEqual } from '#shared/collections/structural-value-equality'
import type { BrowserPageAnnotation } from '#shared/browser/element-grab/browser-grab-types'
import type { BrowserPage } from '#shared/browser/workspaces/browser-workspace-types'
import type {
  PureClientBrowserAnnotations,
  PureClientDesktopBrowserTabMeta
} from '#shared/workspace-session/pure-client-desktop-overlay'
import { readableDraft, type StoredDraft } from './remote-server-draft-origins'
import { foldRepeatedEditorFile } from '#shared/workspace-session/repeated-editor-files'
import type {
  PersistedBrowserPage,
  PersistedOpenFile
} from '#shared/workspace-session/workspace-session-state-types'
import { isPlainRecord } from '#shared/validation/plain-record'

export const OVERLAY_VERSION = 1
export const MIGRATED_WINDOW_KEY = '__migrated__'
// "_" sorts before every window key: builds that merge by key order let a window's own draft win.
export const STAGED_KEY_PREFIX = '__moving__:'
export const MOVED_KEY_PREFIX = '__moved__:'

const isMoveKey = (key: string): boolean =>
  key.startsWith(STAGED_KEY_PREFIX) || key.startsWith(MOVED_KEY_PREFIX)
/** Migrated state first, so a window's own copy is the newer one. */
export const orderedWindowKeys = (byWindow: PersistedServerOverlay['byWindow']): string[] =>
  Object.keys(byWindow)
    .filter((key) => !isMoveKey(key))
    .sort((a, b) =>
      a === MIGRATED_WINDOW_KEY ? -1 : b === MIGRATED_WINDOW_KEY ? 1 : a.localeCompare(b)
    )

/** Staged edits belong to a move that may still be undone: no window reads or clears them. */
export const isStagedDraftsKey = (windowKey: string): boolean =>
  windowKey.startsWith(STAGED_KEY_PREFIX)

export type WindowOverlayBucket = {
  browserPages: Record<string, readonly BrowserPage[]>
  browserTabMeta: Record<string, PureClientDesktopBrowserTabMeta>
  browserAnnotations: Record<string, PureClientBrowserAnnotations>
  drafts: Record<string, StoredDraft>
}

export type PersistedServerOverlay = {
  draftsInitialized: boolean
  byWindow: Record<string, WindowOverlayBucket>
  /** Moves whose unsaved edits reached the windows, so a later recovery must not offer them again. */
  movesWithEditsHandled?: string[]
  /** Windows saved to the session while the file with this server's texts was unreadable, so those are older. */
  isSessionNewer?: true
}

export function emptyOverlayBucket(): WindowOverlayBucket {
  return { browserPages: {}, browserTabMeta: {}, browserAnnotations: {}, drafts: {} }
}

export function isOverlayBucketEmpty(bucket: WindowOverlayBucket): boolean {
  return (
    Object.keys(bucket.browserPages).length === 0 &&
    Object.keys(bucket.browserTabMeta).length === 0 &&
    Object.keys(bucket.browserAnnotations).length === 0 &&
    Object.keys(bucket.drafts).length === 0
  )
}

export const newOverlayEntry = (): PersistedServerOverlay => ({
  draftsInitialized: false,
  byWindow: {}
})

export function isOverlayEntryEmpty(entry: PersistedServerOverlay): boolean {
  return (
    !entry.draftsInitialized &&
    !entry.isSessionNewer &&
    Object.keys(entry.byWindow).length === 0 &&
    !entry.movesWithEditsHandled?.length
  )
}

function parseBucket(raw: unknown, invalid?: () => void): WindowOverlayBucket | null {
  if (!isPlainRecord(raw)) {
    return null
  }
  const bucket = emptyOverlayBucket()
  if (raw.drafts !== undefined && !isPlainRecord(raw.drafts)) {
    invalid?.()
  }
  if (isPlainRecord(raw.browserPages)) {
    for (const [wsId, pages] of Object.entries(raw.browserPages)) {
      if (wsId && Array.isArray(pages) && pages.length > 0) {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: validated array from own persisted JSON file.
        bucket.browserPages[wsId] = pages as readonly BrowserPage[]
      }
    }
  }
  if (isPlainRecord(raw.browserTabMeta)) {
    for (const [wsId, meta] of Object.entries(raw.browserTabMeta)) {
      if (wsId && isPlainRecord(meta)) {
        bucket.browserTabMeta[wsId] = {
          ...(typeof meta.sessionProfileId === 'string' || meta.sessionProfileId === null
            ? { sessionProfileId: meta.sessionProfileId }
            : {}),
          ...(typeof meta.sessionPartition === 'string' || meta.sessionPartition === null
            ? { sessionPartition: meta.sessionPartition }
            : {})
        }
      }
    }
  }
  if (isPlainRecord(raw.browserAnnotations)) {
    for (const [pageId, entry] of Object.entries(raw.browserAnnotations)) {
      if (
        pageId &&
        isPlainRecord(entry) &&
        typeof entry.worktreeId === 'string' &&
        entry.worktreeId &&
        Array.isArray(entry.annotations) &&
        entry.annotations.length > 0
      ) {
        bucket.browserAnnotations[pageId] = {
          worktreeId: entry.worktreeId,
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: validated array from own persisted JSON file.
          annotations: entry.annotations as readonly BrowserPageAnnotation[]
        }
      }
    }
  }
  if (isPlainRecord(raw.drafts)) {
    for (const [tabKey, file] of Object.entries(raw.drafts)) {
      if (
        tabKey &&
        isPlainRecord(file) &&
        typeof file.filePath === 'string' &&
        typeof file.worktreeId === 'string' &&
        typeof file.dirtyDraftContent === 'string'
      ) {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: validated persisted open file from own JSON file.
        bucket.drafts[tabKey] = file as PersistedOpenFile
      } else {
        invalid?.()
      }
    }
  }
  return isOverlayBucketEmpty(bucket) ? null : bucket
}

/**
 * No window of this run has read these buckets yet, so none may keep one as its own: a window restored
 * under its old key would hold back a text that another one recovers and then saves or discards.
 */
function withoutWindowOwners(byWindow: PersistedServerOverlay['byWindow']): typeof byWindow {
  const shared = emptyOverlayBucket()
  const out: typeof byWindow = {}
  for (const key of orderedWindowKeys(byWindow)) {
    const { browserPages, browserTabMeta, browserAnnotations, drafts } = byWindow[key]!
    Object.assign(shared.browserPages, browserPages)
    Object.assign(shared.browserTabMeta, browserTabMeta)
    Object.assign(shared.browserAnnotations, browserAnnotations)
    for (const [tabKey, draft] of Object.entries(drafts)) {
      const file = readableDraft(draft, undefined)
      const older = shared.drafts[tabKey]
      shared.drafts[tabKey] = older ? foldRepeatedEditorFile(file, older) : file
    }
  }
  if (!isOverlayBucketEmpty(shared)) {
    out[MIGRATED_WINDOW_KEY] = shared
  }
  for (const key of Object.keys(byWindow).filter(isMoveKey)) {
    out[key] = byWindow[key]!
  }
  return out
}

export function parsePersistedOverlayFile(
  raw: unknown,
  invalid?: () => void
): Map<string, PersistedServerOverlay> {
  const out = new Map<string, PersistedServerOverlay>()
  if (!isPlainRecord(raw) || raw.version !== OVERLAY_VERSION || !isPlainRecord(raw.servers)) {
    invalid?.()
    return out
  }
  for (const [envId, serverRaw] of Object.entries(raw.servers)) {
    if (!envId || !isPlainRecord(serverRaw)) {
      invalid?.()
      continue
    }
    const byWindow: Record<string, WindowOverlayBucket> = {}
    if (serverRaw.byWindow !== undefined && !isPlainRecord(serverRaw.byWindow)) {
      invalid?.()
    }
    if (isPlainRecord(serverRaw.byWindow)) {
      for (const [winKey, bucketRaw] of Object.entries(serverRaw.byWindow)) {
        if (!winKey || !isPlainRecord(bucketRaw)) {
          invalid?.()
        }
        const parsed =
          parseBucket(bucketRaw, invalid) ??
          (isStagedDraftsKey(winKey) ? emptyOverlayBucket() : null)
        if (winKey && parsed) {
          byWindow[winKey] = parsed
        }
      }
    }
    const draftsInitialized = serverRaw.draftsInitialized === true
    const handled = Array.isArray(serverRaw.movesWithEditsHandled)
      ? serverRaw.movesWithEditsHandled.filter((id): id is string => typeof id === 'string')
      : []
    const entry: PersistedServerOverlay = {
      draftsInitialized,
      byWindow: withoutWindowOwners(byWindow),
      ...(handled.length > 0 ? { movesWithEditsHandled: handled } : {}),
      ...(serverRaw.isSessionNewer === true ? { isSessionNewer: true } : {})
    }
    if (!isOverlayEntryEmpty(entry)) {
      out.set(envId, entry)
    }
  }
  return out
}

export function sameOverlayDraft(a: StoredDraft | undefined, b: StoredDraft): boolean {
  return (
    a !== undefined &&
    a.dirtyDraftContent === b.dirtyDraftContent &&
    a.startedHere === b.startedHere &&
    a.waiting === b.waiting &&
    a.continuedElsewhere === b.continuedElsewhere &&
    a.filePath === b.filePath &&
    a.relativePath === b.relativePath &&
    a.worktreeId === b.worktreeId &&
    a.language === b.language &&
    a.isPreview === b.isPreview &&
    a.lastKnownDiskSignature === b.lastKnownDiskSignature &&
    structuralValuesEqual(a.strandedDrafts, b.strandedDrafts)
  )
}

export function sameOverlayMeta(
  a: PureClientDesktopBrowserTabMeta | undefined,
  b: PureClientDesktopBrowserTabMeta
): boolean {
  return (
    a !== undefined &&
    a.sessionProfileId === b.sessionProfileId &&
    a.sessionPartition === b.sessionPartition
  )
}

export function sameOverlayAnnotations(
  a: PureClientBrowserAnnotations | undefined,
  b: PureClientBrowserAnnotations
): boolean {
  return (
    a !== undefined &&
    a.worktreeId === b.worktreeId &&
    structuralValuesEqual(a.annotations, b.annotations)
  )
}

export function sameOverlayPages(
  a: readonly PersistedBrowserPage[] | undefined,
  b: readonly PersistedBrowserPage[]
): boolean {
  if (!a || a.length !== b.length) {
    return false
  }
  return a.every(
    (left, i) =>
      left.id === b[i]!.id &&
      left.url === b[i]!.url &&
      left.title === b[i]!.title &&
      left.worktreeId === b[i]!.worktreeId &&
      left.browserRuntimeEnvironmentId === b[i]!.browserRuntimeEnvironmentId &&
      structuralValuesEqual(left.annotations, b[i]!.annotations)
  )
}
