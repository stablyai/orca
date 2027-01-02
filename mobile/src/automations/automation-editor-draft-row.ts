import * as z from 'zod'
import { canonicalJson } from '#shared/json/canonical-json'
import {
  durableDraftRow,
  durableDraftRowKey,
  pageDraftRowBackend,
  type DurableDraftRow
} from '../drafts/durable-draft-rows'
import type { AutomationDraft } from './automation-draft'
import {
  markTextStarts,
  readTextStarts,
  saveTextStarts,
  type TextStarts
} from './automation-text-starts'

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

type Slot = {
  edits: AutomationDraftEdits | null
  // The key a new automation went out under, its answer still missing: saved with the form it belongs to.
  creationKey?: string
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
const creationKeySchema = z.object({ creationKey: z.string().optional() })

const savedSlot = ({ edits, creationKey }: Slot) =>
  edits && creationKey ? { ...edits, creationKey } : edits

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

/** The saved edits to lay over the form: not those of fields the user has changed since it opened. */
export function untouchedEdits(
  form: AutomationDraft,
  original: AutomationDraft,
  edits: AutomationDraftEdits
): AutomationDraftEdits {
  const before = new Map(Object.entries(original))
  const now = new Map(Object.entries(form))
  return Object.fromEntries(
    Object.entries(edits).filter(([key]) => now.get(key) === before.get(key))
  )
}

function slotFor(key: string): Slot {
  let slot = slots.get(key)
  if (!slot) {
    const created: Slot = {
      edits: null,
      dropped: false,
      closed: false,
      onRestore: null,
      onReplace: null,
      row: durableDraftRow(key, {
        backend: () => {
          void readTextStarts(key)
          return pageDraftRowBackend(key)
        },
        snapshot: () => savedSlot(created),
        saved: (unchanged) => {
          markTextStarts(key, created.edits ?? {}, {})
          saveTextStarts(key, unchanged)
        },
        restore: (saved) => {
          const parsed = editsSchema.safeParse(saved)
          if (created.dropped || !parsed.success || Object.keys(parsed.data).length === 0) {
            return
          }
          // Fields typed before the read landed win over the saved copy.
          created.edits = { ...parsed.data, ...created.edits }
          created.creationKey ??= creationKeySchema.safeParse(saved).data?.creationKey
          created.onRestore?.(created.edits)
        },
        // As a whole: a setup from one page and a workspace from the other wouldn't fit together.
        adopt: (saved, before) => {
          if (canonicalJson(savedSlot(created)) === canonicalJson(before)) {
            const replaced = created.edits ?? {}
            created.edits = editsSchema.safeParse(saved).data ?? null
            created.creationKey = creationKeySchema.safeParse(saved).data?.creationKey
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

export function saveAutomationEditorDraft(
  key: string,
  edits: AutomationDraftEdits | null,
  starts: TextStarts = {}
): void {
  const slot = slotFor(key)
  if (slot.closed) {
    return
  }
  markTextStarts(key, edits ?? {}, starts, slot.row.state() === 'pending')
  slot.edits = edits
  if (!edits) {
    slot.creationKey = undefined
  }
  slot.row.save(edits ? 'deferred' : 'immediate')
}

/** Saves the key before the new automation goes out, so the same form can't make a second one after a restart. */
export async function keepAutomationCreationKey(key: string, creationKey: string): Promise<void> {
  const slot = slotFor(key)
  slot.creationKey = creationKey
  slot.row.save('immediate')
  await slot.row.load()
}

/** The key the form last went out under, also before the app was closed; known once the row is loaded. */
export function readAutomationCreationKey(key: string): string | undefined {
  return slotFor(key).creationKey
}

export function loadAutomationEditorDraft(key: string): Promise<void> {
  return slotFor(key).row.load()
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
