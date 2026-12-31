import * as z from 'zod'
import { canonicalJson } from '#shared/json/canonical-json'
import {
  durableDraftRow,
  durableDraftRowKey,
  fitsDeviceStore,
  pageDraftRowBackend,
  type DurableDraftRow
} from '../drafts/durable-draft-rows'
import type { AutomationDraft } from './automation-draft'
import type { TextStarts } from './bot-automation-kept-text'

// Only the fields the user changed are kept, so a field edited elsewhere since then is not reverted.
type AutomationDraftEdits = Partial<AutomationDraft>

const editsSchema = z
  .object({
    targetEdited: z.boolean(),
    setupDecisionEdited: z.boolean(),
    name: z.string(),
    prompt: z.string(),
    agentId: z.string().nullable(),
    surface: z.string(),
    setupId: z.string(),
    workspaceId: z.string(),
    workspaceMode: z.enum(['existing', 'new_per_run']),
    rrule: z.string(),
    timezone: z.string(),
    baseBranch: z.string(),
    setupDecision: z.enum(['inherit', 'run', 'skip']),
    setupTrustHash: z.string(),
    reuseSession: z.boolean(),
    extraAgentArgs: z.string(),
    precheckCommand: z.string(),
    precheckTimeout: z.string(),
    grace: z.string()
  } satisfies Record<keyof AutomationDraft, z.ZodType>)
  .partial()

// Beside the edits in the row.
const startsSchema = z.object({
  starts: z.object({ name: z.string(), prompt: z.string() }).partial()
})
const savedStarts = (saved: unknown): TextStarts => startsSchema.safeParse(saved).data?.starts ?? {}

type Slot = {
  edits: AutomationDraftEdits | null
  /** Which saved text an edited name or prompt started from. */
  starts: TextStarts
  // A drop before the row was read: the stored copy is what was dropped, so it never comes back.
  dropped: boolean
  // Dropped since the editor opened: that editor's later typing is not saved (its automation may exist now).
  closed: boolean
  // The open editor, told whenever a read (the first or a retried one) brings saved edits.
  onRestore: ((edits: AutomationDraftEdits) => void) | null
  // The same editor, told when another page changed the edits it shows.
  onReplace: ((edits: AutomationDraftEdits, before: AutomationDraftEdits) => void) | null
  row: DurableDraftRow
}
const slots = new Map<string, Slot>()

/** One row per authority (the paired host, or a server) and automation, `new` for a create. */
export function automationEditorDraftKey(
  hostId: string,
  executionHost?: string,
  automationId?: string
): string {
  return durableDraftRowKey(
    hostId,
    'automation',
    '',
    `${executionHost ?? 'paired'}:${automationId ?? 'new'}`
  )
}

/** Lays saved edits over the form, except on fields the user has changed since it opened. */
export function laySavedEdits(
  form: AutomationDraft,
  original: AutomationDraft,
  edits: AutomationDraftEdits
): AutomationDraft {
  const before = new Map(Object.entries(original))
  const now = new Map(Object.entries(form))
  const untouched = Object.entries(edits).filter(([key]) => now.get(key) === before.get(key))
  return untouched.length ? { ...form, ...Object.fromEntries(untouched) } : form
}

// Without the starts where the store has room for the edits alone.
function rowOf({ edits, starts }: Slot) {
  const row = { ...edits, starts }
  return edits && Object.keys(starts).length > 0 && fitsDeviceStore(row) ? row : edits
}

function slotFor(key: string): Slot {
  let slot = slots.get(key)
  if (!slot) {
    const created: Slot = {
      edits: null,
      starts: {},
      dropped: false,
      closed: false,
      onRestore: null,
      onReplace: null,
      row: durableDraftRow(key, {
        backend: () => pageDraftRowBackend(key),
        snapshot: () => rowOf(created),
        restore: (saved) => {
          const parsed = editsSchema.safeParse(saved)
          if (created.dropped || !parsed.success || Object.keys(parsed.data).length === 0) {
            return
          }
          // Fields typed before the read landed win over the saved copy.
          created.starts = { ...savedStarts(saved), ...created.starts }
          created.edits = { ...parsed.data, ...created.edits }
          created.onRestore?.(created.edits)
        },
        // As a whole: a setup from one page and a workspace from the other wouldn't fit together.
        adopt: (saved, before) => {
          if (canonicalJson(rowOf(created)) === canonicalJson(before)) {
            const replaced = created.edits ?? {}
            created.edits = editsSchema.safeParse(saved).data ?? null
            created.starts = savedStarts(saved)
            created.onReplace?.(created.edits ?? {}, replaced)
          }
        }
      })
    }
    slot = created
    slots.set(key, slot)
  }
  return slot
}

/** The page's copy: what was read, plus typing kept in memory while the store can't be read. */
export function readAutomationEditorDraft(key: string): AutomationDraftEdits | null {
  return slotFor(key).edits
}

/** Opens the row for an editor: reads it if it hasn't been, and hands saved edits to `onRestore`. */
export function watchAutomationEditorDraft(
  key: string,
  onRestore: (edits: AutomationDraftEdits) => void,
  onReplace: (edits: AutomationDraftEdits, before: AutomationDraftEdits) => void
): () => void {
  const slot = slotFor(key)
  slot.closed = false
  slot.onRestore = onRestore
  slot.onReplace = onReplace
  void slot.row.load()
  return () => {
    if (slot.onRestore === onRestore) {
      slot.onRestore = null
      slot.onReplace = null
    }
  }
}

/** Which saved text the kept name and prompt started from, where that is known. */
export function readAutomationEditorStarts(key: string): TextStarts {
  return slotFor(key).starts
}

export function saveAutomationEditorDraft(
  key: string,
  edits: AutomationDraftEdits | null,
  starts: TextStarts = {}
): void {
  const slot = slotFor(key)
  if (slot.closed) {
    return
  }
  // Only a new edit brings its start along, so opening the form never rewrites the row.
  const startOf = (field: 'name' | 'prompt') => {
    const text = edits?.[field]
    const start = text === slot.edits?.[field] ? slot.starts[field] : starts[field]
    return text === undefined || start === undefined ? {} : { [field]: start }
  }
  slot.starts = { ...startOf('name'), ...startOf('prompt') }
  slot.edits = edits
  slot.row.save(edits ? 'deferred' : 'immediate')
}

// Discarded edits, and edits the host now holds, must not come back.
export function discardAutomationEditorDraft(key: string): void {
  const slot = slotFor(key)
  slot.dropped ||= slot.row.state() === 'pending'
  saveAutomationEditorDraft(key, null)
  slot.closed = true
}

export function dropAutomationEditorDraft(
  ...row: Parameters<typeof automationEditorDraftKey>
): void {
  discardAutomationEditorDraft(automationEditorDraftKey(...row))
}
