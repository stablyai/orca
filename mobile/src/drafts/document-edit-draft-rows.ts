import {
  durableDraftRow,
  keepDurableDraftRow,
  pageDraftRowBackend,
  releaseDurableDraftRow,
  resetDurableDraftRowsForTests,
  workspaceDraftRowKey,
  type DurableDraftRow,
  type DurableDraftRowBackend,
  type WorkspaceDraftScope
} from './durable-draft-rows'
import {
  documentEditDraftSchema,
  loadOrphanedMarkdownDrafts,
  MARKDOWN_DRAFT_INDEX_REFRESH_MS,
  markdownTabDraftKey,
  pruneMarkdownDraftIndex,
  registerMarkdownDraftLocation,
  resetMarkdownDraftIndexForTests,
  type DocumentEditDraft,
  type MarkdownDraftIndexEntry,
  type MarkdownDraftLocation,
  type PersistedMarkdownDraft
} from './markdown-draft-index'

export {
  markdownTabDraftKey,
  type DocumentEditDraft,
  type MarkdownDraftIndexEntry,
  type MarkdownDraftLocation,
  type PersistedMarkdownDraft
}

type MarkdownIndexTarget = { scope: WorkspaceDraftScope; tabId: string }

type Slot = {
  draft: DocumentEditDraft | null
  // Set by the first save; what the row held before then no longer applies.
  saved: boolean
  // The row's edits are on offer in an editor, waiting for Restore or Discard.
  offered: boolean
  markdown?: MarkdownDraftLocation
  // Set for clear-only paths (such as discard after restart) so clearing removes the index without enrolling empty metadata.
  indexTarget?: MarkdownIndexTarget
  indexedMeta: string | null
  indexedAt: number | null
  row: DurableDraftRow
}
const slots = new Map<string, Slot>()

export function fileEditDraftKey(scope: WorkspaceDraftScope, path: string): string {
  return workspaceDraftRowKey('fileEdit', scope, path)
}

const metaKeyOf = (loc: MarkdownDraftLocation) =>
  `${loc.title}\0${loc.relativePath}\0${loc.filePath}`
const sameDraft = (
  a: Pick<DocumentEditDraft, 'content' | 'baseHash' | 'savedAt'>,
  b: Pick<DocumentEditDraft, 'content' | 'baseHash' | 'savedAt'>
) => a.savedAt === b.savedAt && a.baseHash === b.baseHash && a.content === b.content

function wrapMarkdownBackend(slot: Slot, draft: DurableDraftRowBackend): DurableDraftRowBackend {
  return {
    async read() {
      const result = await draft.read()
      if (result.ok && slot.markdown && documentEditDraftSchema.safeParse(result.value).success) {
        // Enroll older drafts into the workspace index when their original tab opens on a newer build.
        const refreshedAt = await registerMarkdownDraftLocation(slot.markdown).catch(() => null)
        if (refreshedAt !== null) {
          slot.indexedMeta = metaKeyOf(slot.markdown)
          slot.indexedAt = refreshedAt
        }
      }
      return result
    },
    async write(value) {
      const md = slot.markdown
      if (value === null) {
        if (!(await draft.write(null))) {
          return false
        }
        slot.indexedMeta = null
        slot.indexedAt = null
        const target = md ?? slot.indexTarget
        if (target) {
          await pruneMarkdownDraftIndex(target.scope, [target.tabId]).catch(() => false)
        }
        return true
      }
      // Write the draft row first so hide-flush delivers the edits immediately without waiting on index round trips.
      if (!(await draft.write(value))) {
        return false
      }
      if (!md) {
        return true
      }
      const meta = metaKeyOf(md)
      const now = Date.now()
      if (
        slot.indexedMeta !== meta ||
        slot.indexedAt === null ||
        now - slot.indexedAt >= MARKDOWN_DRAFT_INDEX_REFRESH_MS
      ) {
        const refreshedAt = await registerMarkdownDraftLocation(md, { refresh: true }).catch(
          () => null
        )
        if (refreshedAt !== null) {
          slot.indexedMeta = meta
          slot.indexedAt = refreshedAt
        }
      }
      return true
    }
  }
}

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
      offered: false,
      markdown,
      indexTarget: markdown ? { scope: markdown.scope, tabId: markdown.tabId } : undefined,
      indexedMeta: null,
      indexedAt: null,
      row: durableDraftRow(key, {
        // The backend clears a draft past the store's cap, so it is encoded once per write.
        backend: () =>
          wrapMarkdownBackend(created, pageDraftRowBackend(key, { clearOverCap: true })),
        snapshot: () => created.draft,
        restore: (value) => {
          const parsed = documentEditDraftSchema.safeParse(value)
          if (!created.saved && parsed.success) {
            created.draft = parsed.data
          }
        }
      })
    }
    slot = created
    slots.set(key, slot)
  }
  return slot
}

/** Undefined while the row could not be read; an unread row must not be overwritten by a clean document. */
export async function loadDocumentEditDraft(
  key: string,
  markdown?: MarkdownDraftLocation
): Promise<DocumentEditDraft | null | undefined> {
  const slot = slotFor(key, markdown)
  await slot.row.load()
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

export function holdDocumentEditDraftOffer(key: string, offered: boolean): void {
  slotFor(key).offered = offered
}

export const hasActiveDocumentEditDraft = (key: string): boolean => {
  const slot = slots.get(key)
  return slot !== undefined && (slot.offered || slot.draft !== null)
}

export const getDocumentEditDraftSnapshot = (key: string): DocumentEditDraft | null =>
  slots.get(key)?.draft ?? null

// The user threw the editor's edits away. Edits on offer stay until that offer's own Discard, and an unread row
// holds nothing from this page.
export function dropDocumentEditDraft(key: string, markdown?: MarkdownDraftLocation): void {
  const slot = slots.get(key)
  if (!slot) {
    return
  }
  if (markdown) {
    slot.markdown = markdown
    slot.indexTarget = { scope: markdown.scope, tabId: markdown.tabId }
  }
  if (!slot.offered && (slot.row.state() === 'loaded' || slot.saved)) {
    saveDocumentEditDraft(key, null, markdown)
  }
}

export function dropMarkdownTabDraft(
  scope: WorkspaceDraftScope,
  tabId: string,
  meta?: { title?: string; relativePath?: string; filePath?: string }
): void {
  const key = markdownTabDraftKey(scope, tabId)
  const slot = slots.get(key)
  if (!slot) {
    return
  }
  slot.indexTarget = { scope, tabId }
  if (meta?.relativePath || meta?.filePath) {
    slot.markdown = {
      scope,
      tabId,
      title: meta.title ?? '',
      relativePath: meta.relativePath ?? '',
      filePath: meta.filePath ?? ''
    }
  }
  if (!slot.offered && (slot.row.state() === 'loaded' || slot.saved)) {
    saveDocumentEditDraft(key, null)
  }
}

/** Only clear the offered version and confirm storage cleared it before removing the orphaned tab. */
export async function discardMarkdownTabDraft(
  scope: WorkspaceDraftScope,
  tabId: string,
  expected?: Pick<DocumentEditDraft, 'content' | 'baseHash' | 'savedAt'>
): Promise<boolean> {
  const key = markdownTabDraftKey(scope, tabId)
  const existing = slots.get(key)
  if (expected && existing?.draft && !sameDraft(existing.draft, expected)) {
    return false
  }
  const backend = pageDraftRowBackend(key)
  const stored = await backend.read()
  if (!stored.ok) {
    return false
  }
  const current = documentEditDraftSchema.safeParse(stored.value)
  if (expected && !existing?.saved && current.success && !sameDraft(current.data, expected)) {
    return false
  }
  const liveSlot = slots.get(key)
  if (!liveSlot) {
    // Clear storage directly without allocating a Slot/Row when the tab was never opened on this page.
    if (!(await backend.write(null))) {
      return false
    }
    await pruneMarkdownDraftIndex(scope, [tabId]).catch(() => false)
    return true
  }
  liveSlot.indexTarget = { scope, tabId }
  await liveSlot.row.load()
  if (
    liveSlot.row.state() !== 'loaded' ||
    (expected && liveSlot.draft !== null && !sameDraft(liveSlot.draft, expected))
  ) {
    return false
  }
  const prevDraft = liveSlot.draft
  const prevOffered = liveSlot.offered
  const prevSaved = liveSlot.saved
  liveSlot.offered = false
  saveDocumentEditDraft(key, null)
  await liveSlot.row.load()
  const cleared = await backend.read()
  if (!cleared.ok || cleared.value !== null) {
    // Restore in-memory state when storage refused the clear (unless a newer edit already replaced it).
    if (liveSlot.draft === null) {
      liveSlot.draft = prevDraft
      liveSlot.offered = prevOffered
      liveSlot.saved = prevSaved
    }
    return false
  }
  releaseDocumentEditDraft(key)
  return true
}

export function loadOrphanedWorkspaceMarkdownDrafts(
  scope: WorkspaceDraftScope,
  openTabIds: readonly string[],
  entries?: readonly MarkdownDraftIndexEntry[]
): Promise<PersistedMarkdownDraft[] | undefined> {
  return loadOrphanedMarkdownDrafts(scope, openTabIds, {
    entries,
    readInMemory: (tabId) => getDocumentEditDraftSnapshot(markdownTabDraftKey(scope, tabId)),
    hasActiveInMemory: (tabId) => hasActiveDocumentEditDraft(markdownTabDraftKey(scope, tabId)),
    isClearedInMemory: (tabId) => {
      const slot = slots.get(markdownTabDraftKey(scope, tabId))
      return slot !== undefined && slot.saved && slot.draft === null && !slot.offered
    }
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
  resetMarkdownDraftIndexForTests()
  resetDurableDraftRowsForTests()
}
