import { canonicalJson } from '#shared/json/canonical-json'
import { decodeDeviceStoreValue } from '../device-store/device-store-value-codec'
import { readPageDeviceStore } from '../mobile-web-shell/bridge/page-storage/page-device-store'
import {
  durableDraftRow,
  fitsDeviceStore,
  keepDurableDraftRow,
  pageDraftRowBackend,
  releaseDurableDraftRow,
  resetDurableDraftRowsForTests,
  splitDraftRowKey,
  workspaceDraftRowKey,
  type DurableDraftRow,
  type DurableDraftRowBackend,
  type WorkspaceDraftScope
} from './durable-draft-rows'
import {
  documentEditDraftSchema,
  loadOrphanedMarkdownDrafts,
  markdownTabDraftKey,
  pruneMarkdownDraftIndex,
  resetMarkdownDraftIndexForTests,
  sameDocumentEditDraft,
  sameWorkspaceDraftScope,
  serializeByKey,
  shrinkDocumentEditDraft,
  wrapMarkdownDraftBackend,
  type DocumentEditDraft,
  type MarkdownDraftIndexEntry,
  type MarkdownDraftLocation,
  type MarkdownIndexedSlot,
  type PersistedMarkdownDraft
} from './markdown-draft-index'

export { markdownTabDraftKey } from './markdown-draft-index'
export type {
  DocumentEditDraft,
  MarkdownDraftIndexEntry,
  MarkdownDraftLocation,
  PersistedMarkdownDraft
} from './markdown-draft-index'

type Slot = MarkdownIndexedSlot & {
  // Set by the first save; what the row held before then no longer applies.
  saved: boolean
  // Edits an editor offers back, waiting for Restore or Discard; the row may hold newer typing meanwhile.
  offered: DocumentEditDraft | null
  row: DurableDraftRow
}
const slots = new Map<string, Slot>()
const pendingDiscardsByKey = new Map<string, Promise<unknown>>()
// Tracks concurrent mutations while a serialized discard is in flight on that key (cleaned up in finally).
const inFlightDiscards = new Map<string, { version: number }>()
const bumpDiscardVersion = (key: string): void => {
  const active = inFlightDiscards.get(key)
  if (active) {
    active.version += 1
  }
}

type AdoptedListener = (before: DocumentEditDraft | null, now: DocumentEditDraft | null) => void
const adoptedListeners = new Map<string, Set<AdoptedListener>>()

/** Tells an open editor that another page changed its saved edits, so it decides again what to offer. */
export function onDocumentEditDraftAdopted(key: string, listener: AdoptedListener): () => void {
  const listeners = adoptedListeners.get(key) ?? new Set()
  adoptedListeners.set(key, listeners.add(listener))
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) {
      adoptedListeners.delete(key)
    }
  }
}

export const fileEditDraftKey = (scope: WorkspaceDraftScope, path: string): string =>
  workspaceDraftRowKey('fileEdit', scope, path)

function slotFor(key: string, markdown?: MarkdownDraftLocation): Slot {
  let slot = slots.get(key)
  if (slot) {
    // Reopened before a pending release ran, so the row stays with this slot.
    keepDurableDraftRow(key)
    if (markdown) {
      slot.markdown = markdown
      slot.indexTarget = { scope: markdown.scope, tabId: markdown.tabId }
    }
  } else {
    const created: Slot = {
      draft: null,
      saved: false,
      offered: null,
      markdown,
      indexTarget: markdown ? { scope: markdown.scope, tabId: markdown.tabId } : undefined,
      indexedMeta: null,
      indexedAt: null,
      indexSeq: 0,
      row: durableDraftRow(key, {
        // The backend shrinks a draft past the store's cap, so one that fits is encoded once per write.
        backend: () =>
          wrapMarkdownDraftBackend(
            created,
            pageDraftRowBackend(key, { shrinkOverCap: shrinkDocumentEditDraft })
          ),
        snapshot: () => created.draft,
        restore: (value) => {
          const parsed = documentEditDraftSchema.safeParse(value)
          if (!created.saved && parsed.success) {
            created.draft = parsed.data
          }
        },
        adopt: (value, before) => {
          const ours = documentEditDraftSchema.safeParse(before).data ?? null
          const theirs = documentEditDraftSchema.safeParse(value).data ?? null
          // A draft past the store's cap comes back shrunk, which is no other page's doing.
          const kept = ours && !fitsDeviceStore(ours) ? shrinkDocumentEditDraft(ours) : ours
          if (
            canonicalJson(created.draft) === canonicalJson(ours) &&
            canonicalJson(theirs) !== canonicalJson(kept)
          ) {
            created.draft = theirs
            created.offered = null
            adoptedListeners.get(key)?.forEach((listener) => listener(ours, theirs))
          }
        }
      })
    }
    slot = created
    slots.set(key, slot)
  }
  bumpDiscardVersion(key)
  return slot
}

/** Undefined while the row could not be read; an unread row must not be overwritten by a clean document. */
export async function loadDocumentEditDraft(
  key: string,
  markdown?: MarkdownDraftLocation
): Promise<DocumentEditDraft | null | undefined> {
  let slot: Slot
  do {
    while (pendingDiscardsByKey.has(key)) {
      await pendingDiscardsByKey.get(key)?.catch(() => undefined)
    }
    slot = slotFor(key, markdown)
    await slot.row.load()
  } while (pendingDiscardsByKey.has(key))
  return slot.row.state() === 'loaded' ? slot.draft : undefined
}

export function saveDocumentEditDraft(
  key: string,
  draft: DocumentEditDraft | null,
  markdown?: MarkdownDraftLocation
): void {
  const slot = slotFor(key, markdown)
  slot.draft = draft
  slot.saved = true
  slot.row.save(draft ? 'deferred' : 'immediate')
}

export function holdDocumentEditDraftOffer(key: string, offered: DocumentEditDraft | null): void {
  slotFor(key).offered = offered
}

export const getDocumentEditDraftOffer = (key: string): DocumentEditDraft | null =>
  slots.get(key)?.offered ?? null

export const hasActiveDocumentEditDraft = (key: string): boolean =>
  Boolean(slots.get(key)?.offered || slots.get(key)?.draft)

export const getDocumentEditDraftSnapshot = (key: string): DocumentEditDraft | null =>
  slots.get(key)?.draft ?? null

// The user threw the editor's edits away. Edits on offer go back in the row until that offer's own Discard, and an
// unread row holds nothing from this page.
export function dropDocumentEditDraft(key: string, markdown?: MarkdownDraftLocation): void {
  const slot = slots.get(key)
  if (!slot) {
    return
  }
  if (markdown) {
    slot.markdown = markdown
    slot.indexTarget = { scope: markdown.scope, tabId: markdown.tabId }
  }
  if (slot.row.state() === 'loaded' || slot.saved) {
    saveDocumentEditDraft(key, slot.offered, markdown)
  }
}

/** `saved` names the draft on offer when that is what the computer has now, so only an older one is left to offer. */
export function dropMarkdownTabDraft(
  scope: WorkspaceDraftScope,
  tabId: string,
  saved?: Pick<DocumentEditDraft, 'content' | 'baseHash'>
): void {
  const key = markdownTabDraftKey(scope, tabId)
  const slot = slots.get(key)
  if (slot) {
    slot.indexTarget = { scope, tabId }
    if (saved && slot.draft?.content === saved.content && slot.draft.baseHash === saved.baseHash) {
      slot.offered = slot.draft.older ?? null
    }
    dropDocumentEditDraft(key)
  }
}

type StoredDraftRead = { ok: true; value: unknown } | { ok: false }

async function readStoredDraftValue(
  key: string,
  fallback?: DurableDraftRowBackend
): Promise<StoredDraftRead> {
  const { hostId, storeKey } = splitDraftRowKey(key)
  const store = readPageDeviceStore(hostId)
  if (!store?.available()) {
    return (fallback ?? pageDraftRowBackend(key)).read()
  }
  const read = await store.read('draft', [storeKey])
  if (read.status !== 'ok') {
    return { ok: false }
  }
  return {
    ok: true,
    value: read.values[0] == null ? null : decodeDeviceStoreValue(read.values[0])
  }
}

function storedDraftIs(read: StoredDraftRead, draft: DocumentEditDraft | null): boolean {
  const stored = read.ok ? documentEditDraftSchema.safeParse(read.value).data : undefined
  return stored !== undefined && draft !== null && sameDocumentEditDraft(stored, draft)
}

/** The draft left once a document's newest one is discarded: the offer it was typed over, if any. */
function draftBehind({ draft, offered }: Slot, live?: string): DocumentEditDraft | null {
  // Discard may beat the first read. The unread row predates the live edits being discarded.
  if (live !== undefined && draft?.content !== live) {
    return draft
  }
  return offered && draft && !sameDocumentEditDraft(offered, draft)
    ? offered
    : (draft?.older ?? null)
}

/** Undoes a discard that storage did not confirm, saving the draft again unless storage still holds it. */
function putDraftBack(
  key: string,
  slot: Slot,
  prev: Pick<Slot, 'draft' | 'offered' | 'saved'>,
  stored: StoredDraftRead
): void {
  const mustSave = prev.draft !== null && !storedDraftIs(stored, prev.draft)
  const activeSlot = slots.get(key)
  if (activeSlot === slot) {
    Object.assign(slot, prev)
    if (prev.draft !== null || prev.offered) {
      keepDurableDraftRow(key)
    }
    if (mustSave) {
      slot.row.save(stored.ok ? 'deferred' : 'immediate')
    }
  } else if (activeSlot === undefined && mustSave) {
    saveDocumentEditDraft(key, prev.draft, slot.markdown)
    if (!stored.ok) {
      slots.get(key)?.row.save('immediate')
    }
  }
}

/**
 * Only clear the offered version and confirm storage dropped it before removing the orphaned tab. An older draft
 * the discarded one was typed over takes its place instead, so `getDocumentEditDraftSnapshot` returns it afterwards.
 */
export function discardMarkdownTabDraft(
  scope: WorkspaceDraftScope,
  tabId: string,
  expected?: Pick<DocumentEditDraft, 'content' | 'baseHash' | 'savedAt'>,
  live?: string
): Promise<boolean> {
  const key = markdownTabDraftKey(scope, tabId)
  return serializeByKey(pendingDiscardsByKey, key, async () => {
    const existing = slots.get(key)
    if (expected && existing?.draft && !sameDocumentEditDraft(existing.draft, expected)) {
      return false
    }
    const backend = existing?.backend ?? pageDraftRowBackend(key)
    const stored = await readStoredDraftValue(key, existing?.backend)
    const current = stored.ok ? documentEditDraftSchema.safeParse(stored.value) : null
    if (
      !stored.ok ||
      (expected &&
        !existing?.saved &&
        current?.success &&
        !sameDocumentEditDraft(current.data, expected))
    ) {
      return false
    }
    const clearDirectly = async (): Promise<boolean> => {
      if (!(await backend.write(null)) || hasActiveDocumentEditDraft(key)) {
        return false
      }
      await pruneMarkdownDraftIndex(scope, [tabId]).catch(() => false)
      return true
    }
    const needsSlot = current?.data && (current.data.older || live !== undefined)
    const liveSlot = slots.get(key) ?? (needsSlot ? slotFor(key) : undefined)
    if (!liveSlot) {
      // Clear storage directly without allocating a Slot/Row when the tab was never opened on this page.
      return clearDirectly()
    }
    await liveSlot.row.load()
    if (
      liveSlot.row.state() !== 'loaded' ||
      (expected && liveSlot.draft !== null && !sameDocumentEditDraft(liveSlot.draft, expected))
    ) {
      return false
    }
    const currentSlot = slots.get(key)
    if (currentSlot !== liveSlot) {
      return currentSlot ? false : clearDirectly()
    }
    const prev = { draft: liveSlot.draft, offered: liveSlot.offered, saved: liveSlot.saved }
    const older = draftBehind(liveSlot, live)
    liveSlot.offered = older
    saveDocumentEditDraft(key, older)
    liveSlot.row.save('immediate')
    const tracker = { version: 0 }
    inFlightDiscards.set(key, tracker)
    try {
      await liveSlot.row.load()
      const cleared = await readStoredDraftValue(key, liveSlot.backend ?? backend)
      const superseded = tracker.version !== 0
      if (!cleared.ok || (cleared.value !== null && !storedDraftIs(cleared, older))) {
        if (!superseded) {
          putDraftBack(key, liveSlot, prev, cleared)
        }
        return false
      }
      if (
        superseded ||
        liveSlot.draft !== older ||
        liveSlot.offered !== older ||
        slots.get(key) !== liveSlot
      ) {
        return false
      }
      if (older) {
        return true
      }
      await pruneMarkdownDraftIndex(scope, [tabId]).catch(() => false)
      if (tracker.version === 0 && slots.get(key) === liveSlot) {
        releaseDocumentEditDraft(key)
      }
      return true
    } finally {
      if (inFlightDiscards.get(key) === tracker) {
        inFlightDiscards.delete(key)
      }
    }
  })
}

export function loadOrphanedWorkspaceMarkdownDrafts(
  scope: WorkspaceDraftScope,
  openTabIds: readonly string[],
  entries?: readonly MarkdownDraftIndexEntry[]
): Promise<PersistedMarkdownDraft[] | undefined> {
  const keyOf = (tabId: string) => markdownTabDraftKey(scope, tabId)
  return loadOrphanedMarkdownDrafts(scope, openTabIds, {
    entries,
    inMemoryEntries: () =>
      Array.from(slots.values()).flatMap((s) =>
        s.draft !== null && s.markdown && sameWorkspaceDraftScope(s.markdown.scope, scope)
          ? [{ ...s.markdown, refreshedAt: s.indexedAt ?? 0 }]
          : []
      ),
    readInMemory: (tabId) => getDocumentEditDraftSnapshot(keyOf(tabId)),
    hasActiveInMemory: (tabId) => hasActiveDocumentEditDraft(keyOf(tabId)),
    isClearedInMemory: (tabId) =>
      Boolean(slots.get(keyOf(tabId))?.saved && !hasActiveDocumentEditDraft(keyOf(tabId)))
  })
}

/** A closed document with nothing to keep lets its slot and row go once its reads and writes settle. */
export function releaseDocumentEditDraft(key: string): void {
  const slot = slots.get(key)
  if (!slot || slot.draft !== null || slot.offered) {
    return
  }
  releaseDurableDraftRow(key, () => {
    if (slots.get(key) === slot) {
      slots.delete(key)
    }
  })
}

export function resetDocumentEditDraftRowsForTests(): void {
  slots.clear()
  pendingDiscardsByKey.clear()
  inFlightDiscards.clear()
  resetMarkdownDraftIndexForTests()
  resetDurableDraftRowsForTests()
}
