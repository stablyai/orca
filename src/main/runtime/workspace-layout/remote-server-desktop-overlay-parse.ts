// Parsing and structural equality helpers for RemoteServerDesktopOverlayStore.

import { structuralValuesEqual } from '../../../shared/collections/structural-value-equality'
import type { BrowserPage } from '../../../shared/browser/workspaces/browser-workspace-types'
import type {
  PureClientDesktopBrowserTabMeta,
  PureClientTabSelection
} from '../../../shared/workspace-session/pure-client-desktop-overlay'
import type {
  PersistedBrowserPage,
  PersistedOpenFile
} from '../../../shared/workspace-session/workspace-session-state-types'
import { isPlainRecord } from '../../../shared/validation/plain-record'

export const OVERLAY_VERSION = 1
export const MIGRATED_WINDOW_KEY = '__migrated__'
// "_" sorts before every window key: builds that merge by key order let a window's own draft win.
export const STAGED_KEY_PREFIX = '__moving__:'

/** Staged edits belong to a move that may still be undone: no window reads or clears them. */
export const isStagedDraftsKey = (windowKey: string): boolean =>
  windowKey.startsWith(STAGED_KEY_PREFIX)

export type WindowOverlayBucket = {
  browserPages: Record<string, readonly BrowserPage[]>
  browserTabMeta: Record<string, PureClientDesktopBrowserTabMeta>
  drafts: Record<string, PersistedOpenFile>
}

export type PersistedServerOverlay = {
  draftsInitialized: boolean
  byWindow: Record<string, WindowOverlayBucket>
  /** Shared by windows: only the one drawing a workspace reports it, so the latest report wins. */
  tabSelection: Record<string, PureClientTabSelection>
  /** Moves whose unsaved edits reached the windows, so a later recovery must not offer them again. */
  movesWithEditsHandled?: string[]
}

export function emptyOverlayBucket(): WindowOverlayBucket {
  return { browserPages: {}, browserTabMeta: {}, drafts: {} }
}

export function isOverlayBucketEmpty(bucket: WindowOverlayBucket): boolean {
  return (
    Object.keys(bucket.browserPages).length === 0 &&
    Object.keys(bucket.browserTabMeta).length === 0 &&
    Object.keys(bucket.drafts).length === 0
  )
}

export function isOverlayEntryEmpty(entry: PersistedServerOverlay): boolean {
  return (
    !entry.draftsInitialized &&
    Object.keys(entry.byWindow).length === 0 &&
    Object.keys(entry.tabSelection).length === 0 &&
    !entry.movesWithEditsHandled?.length
  )
}

function parseBucket(raw: unknown): WindowOverlayBucket | null {
  if (!isPlainRecord(raw)) {
    return null
  }
  const bucket = emptyOverlayBucket()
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
      }
    }
  }
  return isOverlayBucketEmpty(bucket) ? null : bucket
}

function parseTabSelection(raw: unknown): PureClientTabSelection | null {
  if (!isPlainRecord(raw) || !isPlainRecord(raw.groups)) {
    return null
  }
  const groups: Record<string, { activeTabId: string; recentTabIds: string[] }> = {}
  for (const [groupId, group] of Object.entries(raw.groups)) {
    if (isPlainRecord(group) && typeof group.activeTabId === 'string') {
      const recent = Array.isArray(group.recentTabIds) ? group.recentTabIds : []
      groups[groupId] = {
        activeTabId: group.activeTabId,
        recentTabIds: recent.filter((id): id is string => typeof id === 'string')
      }
    }
  }
  return {
    ...(typeof raw.activeGroupId === 'string' ? { activeGroupId: raw.activeGroupId } : {}),
    groups
  }
}

export function parsePersistedOverlayFile(raw: unknown): Map<string, PersistedServerOverlay> {
  const out = new Map<string, PersistedServerOverlay>()
  if (!isPlainRecord(raw) || raw.version !== OVERLAY_VERSION || !isPlainRecord(raw.servers)) {
    return out
  }
  for (const [envId, serverRaw] of Object.entries(raw.servers)) {
    if (!envId || !isPlainRecord(serverRaw)) {
      continue
    }
    const byWindow: Record<string, WindowOverlayBucket> = {}
    if (isPlainRecord(serverRaw.byWindow)) {
      for (const [winKey, bucketRaw] of Object.entries(serverRaw.byWindow)) {
        const parsed =
          parseBucket(bucketRaw) ?? (isStagedDraftsKey(winKey) ? emptyOverlayBucket() : null)
        if (winKey && parsed) {
          byWindow[winKey] = parsed
        }
      }
    }
    const draftsInitialized = serverRaw.draftsInitialized === true
    const tabSelection: Record<string, PureClientTabSelection> = {}
    if (isPlainRecord(serverRaw.tabSelection)) {
      for (const [worktreeId, selectionRaw] of Object.entries(serverRaw.tabSelection)) {
        const parsed = parseTabSelection(selectionRaw)
        if (parsed) {
          tabSelection[worktreeId] = parsed
        }
      }
    }
    const handled = Array.isArray(serverRaw.movesWithEditsHandled)
      ? serverRaw.movesWithEditsHandled.filter((id): id is string => typeof id === 'string')
      : []
    const entry: PersistedServerOverlay = {
      draftsInitialized,
      byWindow,
      tabSelection,
      ...(handled.length > 0 ? { movesWithEditsHandled: handled } : {})
    }
    if (!isOverlayEntryEmpty(entry)) {
      out.set(envId, entry)
    }
  }
  return out
}

export function sameOverlayDraft(a: PersistedOpenFile | undefined, b: PersistedOpenFile): boolean {
  return (
    a !== undefined &&
    a.dirtyDraftContent === b.dirtyDraftContent &&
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
