// Unsaved texts a window reopened as files of their own, so no other window's copy opens them again.

import type { PureClientDesktopOverlayPatch } from '../../../shared/workspace-session/pure-client-desktop-overlay'
import { unsavedDraftFiles } from '../../../shared/workspace-session/repeated-editor-files'
import {
  isOverlayBucketEmpty,
  isStagedDraftsKey,
  type PersistedServerOverlay
} from './remote-server-desktop-overlay-parse'
import type { StoredDraft } from './remote-server-draft-origins'
import { applyOverlayPatchToEntry } from './remote-server-desktop-overlay-mutate'
import type { OverlayHeldOutsideWindow } from './remote-server-draft-hand-over'

type TextsByFile = Map<string, ReadonlySet<string>>

/** Per window: the texts its page still holds, which it would send again. */
type RecoveredTextsByPage = Map<string, TextsByFile>

/** `draft` without `texts`; `inTab`: its own text is a tab's, which stays. */
export function withoutTexts(
  draft: StoredDraft,
  texts: ReadonlySet<string>,
  inTab: boolean
): StoredDraft | null {
  const isKept = (text: string | undefined): boolean => text === undefined || !texts.has(text)
  const { strandedDrafts = [], ...own } = draft
  const waiting = strandedDrafts.filter((file) => isKept(file.dirtyDraftContent))
  if (inTab || isKept(own.dirtyDraftContent)) {
    return waiting.length === strandedDrafts.length
      ? draft
      : { ...own, ...(waiting.length > 0 ? { strandedDrafts: waiting } : {}) }
  }
  const [next, ...others] = waiting
  return next
    ? {
        ...own,
        dirtyDraftContent: next.dirtyDraftContent,
        lastKnownDiskSignature: next.lastKnownDiskSignature,
        ...(others.length > 0 ? { strandedDrafts: others } : {})
      }
    : null
}

/** Drops the texts `windowKey` reopened from every other copy; that window's own patch states its own. */
function dropRecoveredTexts(
  entry: PersistedServerOverlay,
  heldByPages: RecoveredTextsByPage,
  windowKey: string,
  recovered: NonNullable<PureClientDesktopOverlayPatch['draftsRecovered']>,
  isWindowLive: ((windowKey: string) => boolean) | undefined
): boolean {
  let changed = false
  for (const [otherKey, bucket] of Object.entries(entry.byWindow)) {
    if (otherKey === windowKey || isStagedDraftsKey(otherKey)) {
      continue
    }
    const isLive = isWindowLive?.(otherKey) === true
    for (const [tabKey, list] of Object.entries(recovered)) {
      const held = bucket.drafts[tabKey]
      const texts = new Set(list)
      const next = held && withoutTexts(held, texts, isLive && !held.waiting)
      if (!held || next === held) {
        continue
      }
      changed = true
      if (next) {
        bucket.drafts[tabKey] = next
      } else {
        delete bucket.drafts[tabKey]
      }
      if (isLive) {
        const files: TextsByFile = heldByPages.get(otherKey) ?? new Map()
        files.set(tabKey, new Set([...(files.get(tabKey) ?? []), ...texts]))
        heldByPages.set(otherKey, files)
      }
    }
    if (isOverlayBucketEmpty(bucket)) {
      delete entry.byWindow[otherKey]
    }
  }
  return changed
}

/** `patch` without the texts another window reopened, for as long as this window's page repeats them. */
function withoutRecoveredTexts<T extends PureClientDesktopOverlayPatch>(
  heldByPages: RecoveredTextsByPage,
  windowKey: string,
  patch: T
): T {
  const files = heldByPages.get(windowKey)
  if (!files) {
    return patch
  }
  // The page let go of the file: the same text sent later was typed anew.
  for (const tabKey of patch.draftsRemove ?? []) {
    if (!patch.draftsSet?.[tabKey]) {
      files.delete(tabKey)
    }
  }
  if (!patch.draftsSet) {
    return patch
  }
  const draftsSet = { ...patch.draftsSet }
  const draftsRemove = [...(patch.draftsRemove ?? [])]
  for (const [tabKey, texts] of files) {
    const sent = draftsSet[tabKey]
    if (!sent) {
      continue
    }
    const next = withoutTexts(sent, texts, !sent.waiting)
    if (next === sent) {
      const repeats = unsavedDraftFiles([sent]).some((file) => texts.has(file.dirtyDraftContent!))
      if (!repeats) {
        files.delete(tabKey)
      }
    } else if (next) {
      draftsSet[tabKey] = next
    } else {
      delete draftsSet[tabKey]
      if (!draftsRemove.includes(tabKey)) {
        draftsRemove.push(tabKey)
      }
    }
  }
  return { ...patch, draftsSet, draftsRemove }
}

/** The texts windows reopened as files of their own, per server. */
export class RecoveredTexts {
  private readonly byServer = new Map<string, RecoveredTextsByPage>()

  applyPatch(
    environmentId: string,
    entry: PersistedServerOverlay,
    windowKey: string,
    patch: PureClientDesktopOverlayPatch,
    isWindowLive: ((windowKey: string) => boolean) | undefined,
    heldOutside: OverlayHeldOutsideWindow | undefined,
    keepMovedDrafts: boolean
  ): boolean {
    const heldByPages: RecoveredTextsByPage = this.byServer.get(environmentId) ?? new Map()
    this.byServer.set(environmentId, heldByPages)
    const recovered = patch.draftsRecovered ?? {}
    const isRecovered = dropRecoveredTexts(entry, heldByPages, windowKey, recovered, isWindowLive)
    const isPatched = applyOverlayPatchToEntry(
      entry,
      windowKey,
      withoutRecoveredTexts(heldByPages, windowKey, patch),
      isWindowLive,
      heldOutside,
      keepMovedDrafts
    )
    return isRecovered || isPatched
  }

  forgetWindow(windowKey: string): void {
    this.byServer.forEach((pages) => pages.delete(windowKey))
  }

  forgetServer(environmentId: string): void {
    this.byServer.delete(environmentId)
  }
}
