import {
  durableDraftRow,
  keepDurableDraftRow,
  pageDraftRowBackend,
  releaseDurableDraftRow,
  workspaceDraftRowKey,
  type DurableDraftRow,
  type WorkspaceDraftScope
} from './durable-draft-rows'
import {
  documentEditDraftSchema,
  markdownRecoveryBackend,
  markdownTabDraftKey,
  type MarkdownDraftLocation,
  type RecoveredMarkdownDraft
} from './markdown-draft-recovery'

export { markdownTabDraftKey }

/** Unsaved edits to a file or Markdown tab, with the hash of the host's version they were made against. */
export type DocumentEditDraft = { content: string; baseHash: string; savedAt: number }

type Slot = {
  draft: DocumentEditDraft | null
  // Set by the first save; what the row held before then no longer applies.
  saved: boolean
  // The row's edits are on offer in an editor, waiting for Restore or Discard.
  offered: boolean
  row: DurableDraftRow
  markdown?: MarkdownDraftLocation
}
const slots = new Map<string, Slot>()

export function fileEditDraftKey(scope: WorkspaceDraftScope, path: string): string {
  return workspaceDraftRowKey('fileEdit', scope, path)
}

function slotFor(key: string, markdown?: MarkdownDraftLocation): Slot {
  let slot = slots.get(key)
  if (slot) {
    // Reopened before a pending release ran, so the row stays with this slot.
    keepDurableDraftRow(key)
    slot.markdown = markdown ?? slot.markdown
  } else {
    const created: Slot = {
      draft: null,
      saved: false,
      offered: false,
      markdown,
      row: durableDraftRow(key, {
        // The backend clears a draft past the store's cap, so it is encoded once per write.
        backend: () => {
          const draft = pageDraftRowBackend(key, { clearOverCap: true })
          return created.markdown ? markdownRecoveryBackend(created.markdown, draft) : draft
        },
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

export function saveDocumentEditDraft(key: string, draft: DocumentEditDraft | null): void {
  const slot = slotFor(key)
  slot.draft = draft
  slot.saved = true
  slot.row.save(draft ? 'deferred' : 'immediate')
}

export function holdDocumentEditDraftOffer(key: string, offered: boolean): void {
  slotFor(key).offered = offered
}

// The user threw the editor's edits away. Edits on offer stay until that offer's own Discard, and an unread row
// holds nothing from this page.
export function dropDocumentEditDraft(key: string): void {
  const slot = slotFor(key)
  if (!slot.offered && slot.row.state() === 'loaded') {
    saveDocumentEditDraft(key, null)
  }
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

function isSameDraft(first: DocumentEditDraft, second: DocumentEditDraft): boolean {
  return (
    first.savedAt === second.savedAt &&
    first.baseHash === second.baseHash &&
    first.content === second.content
  )
}

/** Only clear the version shown in the recovery sheet, and confirm the clear reached storage. */
export async function discardRecoveredMarkdownDraft(
  scope: WorkspaceDraftScope,
  draft: RecoveredMarkdownDraft
): Promise<boolean> {
  const key = markdownTabDraftKey(scope, draft.tabId)
  const backend = pageDraftRowBackend(key)
  const stored = await backend.read()
  if (!stored.ok) {
    return false
  }
  const current = documentEditDraftSchema.safeParse(stored.value)
  if (current.success && !isSameDraft(current.data, draft)) {
    return false
  }
  const slot = slotFor(key, { scope, tabId: draft.tabId, path: draft.path })
  await slot.row.load()
  if (slot.row.state() !== 'loaded' || (slot.draft !== null && !isSameDraft(slot.draft, draft))) {
    return false
  }
  slot.offered = false
  saveDocumentEditDraft(key, null)
  await slot.row.load()
  const cleared = await backend.read()
  releaseDocumentEditDraft(key)
  return cleared.ok && cleared.value === null
}
