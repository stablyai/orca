import * as z from 'zod'
import { canonicalJson } from '#shared/json/canonical-json'
import {
  durableDraftRow,
  durableDraftRowKey,
  fitsDeviceStore,
  pageDraftRowBackend,
  type DurableDraftRow
} from '../drafts/durable-draft-rows'
import { normalizedDraftField, type AutomationDraft } from './automation-draft'
import {
  markTextStarts,
  readTextStarts,
  saveTextStarts,
  type TextStarts
} from './automation-text-starts'

// Only the fields the user changed are kept, so a field edited elsewhere since then is not reverted.
type AutomationDraftEdits = Partial<AutomationDraft>

const draftSchema = z.object({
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
const editsSchema = draftSchema.partial()
const formSchema = draftSchema.partial({
  targetEdited: true,
  setupDecisionEdited: true,
  surface: true,
  setupTrustHash: true
})
const sentSchema = z.object({
  sent: z.object({
    creationKey: z.string(),
    form: formSchema.optional(),
    firstForm: formSchema.optional(),
    priorForms: z.array(formSchema).optional(),
    trimmed: z.boolean().optional(),
    trimmedFields: z.array(z.string()).optional(),
    untouched: formSchema
  })
})

/** A new automation as sent under its key; `firstForm`/`priorForms` preserve distinct earlier sends (omitted when equal to `form` or trimmed for storage), `trimmedFields` records fields that differed from `untouched` in trimmed forms so resets to defaults survive restart, and `untouched` is the form its saved edits are laid over. */
type SentAutomation = {
  creationKey: string
  form?: AutomationDraft
  firstForm?: AutomationDraft
  priorForms?: AutomationDraft[]
  trimmed?: boolean
  trimmedFields?: string[]
  untouched: AutomationDraft
}

type SentAutomationInput = Omit<SentAutomation, 'form'> & { form: AutomationDraft }

const MAX_PRIOR_SENT_FORMS = 8

function mergeTrimmedFields(
  existing: readonly string[] | undefined,
  dropped: readonly AutomationDraft[],
  untouched: AutomationDraft
): string[] | undefined {
  const keys = new Set(existing)
  const base = new Map(Object.entries(untouched))
  for (const form of dropped) {
    for (const [key, value] of Object.entries(form)) {
      if (
        key !== 'targetEdited' &&
        key !== 'setupDecisionEdited' &&
        key !== 'setupTrustHash' &&
        normalizedDraftField(key, value, form) !==
          normalizedDraftField(key, base.get(key), untouched)
      ) {
        keys.add(key)
      }
    }
  }
  return keys.size > 0 ? [...keys].sort() : undefined
}

function normalizeSentAutomation(
  sent: SentAutomationInput,
  previous?: SentAutomation
): SentAutomation {
  const sameKey = previous?.creationKey === sent.creationKey
  const firstCandidate = sameKey
    ? (previous.firstForm ?? previous.form ?? sent.firstForm ?? sent.form)
    : (sent.firstForm ?? sent.form)
  const formJson = canonicalJson(sent.form)
  const firstForm = canonicalJson(firstCandidate) === formJson ? undefined : firstCandidate
  const seen = new Set<string>([formJson])
  if (firstForm) {
    seen.add(canonicalJson(firstForm))
  }
  const candidates = [
    ...(sameKey
      ? [
          ...(previous.firstForm ? [previous.firstForm] : []),
          ...(previous.priorForms ?? []),
          ...(previous.form ? [previous.form] : [])
        ]
      : []),
    ...(sent.firstForm ? [sent.firstForm] : []),
    ...(sent.priorForms ?? [])
  ]
  const unique: AutomationDraft[] = []
  for (const candidate of candidates) {
    const json = canonicalJson(candidate)
    if (!seen.has(json)) {
      seen.add(json)
      unique.push(candidate)
    }
  }
  const overflow =
    unique.length > MAX_PRIOR_SENT_FORMS ? unique.slice(0, -MAX_PRIOR_SENT_FORMS) : []
  const priorForms =
    unique.length > MAX_PRIOR_SENT_FORMS ? unique.slice(-MAX_PRIOR_SENT_FORMS) : unique
  const trimmed = Boolean(sent.trimmed) || (sameKey && Boolean(previous.trimmed))
  const trimmedFields = mergeTrimmedFields(
    sameKey
      ? [...(previous.trimmedFields ?? []), ...(sent.trimmedFields ?? [])]
      : sent.trimmedFields,
    overflow,
    sent.untouched
  )
  return {
    creationKey: sent.creationKey,
    form: sent.form,
    ...(firstForm ? { firstForm } : {}),
    ...(priorForms.length > 0 ? { priorForms } : {}),
    ...(trimmed ? { trimmed: true } : {}),
    ...(trimmedFields ? { trimmedFields } : {}),
    untouched: sent.untouched
  }
}

/** Progressively trims oldest sent history so latest `edits` (and `creationKey` when room allows) stay under the store cap; returns `undefined` when nothing left to trim so the last fitting draft stays intact. */
function shrinkAutomationEditorDraft(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !('sent' in value)) {
    return undefined
  }
  const edits = editsSchema.safeParse(value)
  if (!edits.success || Object.keys(edits.data).length === 0) {
    return undefined
  }
  const parsedSent = sentSchema.safeParse(value)
  if (!parsedSent.success) {
    return edits.data
  }
  const { sent } = parsedSent.data
  if (sent.priorForms && sent.priorForms.length > 0) {
    const dropCount = Math.ceil(sent.priorForms.length / 2)
    const dropped = sent.priorForms.slice(0, dropCount)
    const remaining = sent.priorForms.slice(dropCount)
    const trimmedFields = mergeTrimmedFields(sent.trimmedFields, dropped, sent.untouched)
    const { priorForms: _dropped, ...rest } = sent
    return {
      ...edits.data,
      sent: {
        ...rest,
        ...(remaining.length > 0 ? { priorForms: remaining } : {}),
        ...(trimmedFields ? { trimmedFields } : {}),
        trimmed: true
      }
    }
  }
  if (sent.firstForm !== undefined) {
    const trimmedFields = mergeTrimmedFields(sent.trimmedFields, [sent.firstForm], sent.untouched)
    const { firstForm: _dropped, priorForms: _empty, ...rest } = sent
    return {
      ...edits.data,
      sent: {
        ...rest,
        ...(trimmedFields ? { trimmedFields } : {}),
        trimmed: true
      }
    }
  }
  if (sent.form !== undefined) {
    const trimmedFields = mergeTrimmedFields(sent.trimmedFields, [sent.form], sent.untouched)
    const { form: _dropped, priorForms: _empty, ...rest } = sent
    return {
      ...edits.data,
      sent: {
        ...rest,
        ...(trimmedFields ? { trimmedFields } : {}),
        trimmed: true
      }
    }
  }
  if (sent.trimmedFields !== undefined) {
    const { trimmedFields: _dropped, priorForms: _empty, ...rest } = sent
    return { ...edits.data, sent: { ...rest, trimmed: true } }
  }
  return edits.data
}

function fitAutomationEditorDraft(value: unknown): unknown {
  let kept = value
  while (kept != null && !fitsDeviceStore(kept)) {
    const next = shrinkAutomationEditorDraft(kept)
    if (next === undefined) {
      return undefined
    }
    kept = next
  }
  return kept
}

type Slot = {
  edits: AutomationDraftEdits | null
  // Sent with its answer still missing: saved with the form it belongs to.
  sent?: SentAutomation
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

const savedSlot = ({ edits, sent }: Slot) => (edits && sent ? { ...edits, sent } : edits)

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
          return pageDraftRowBackend(key, { shrinkOverCap: shrinkAutomationEditorDraft })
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
          created.sent ??= sentSchema.safeParse(saved).data?.sent
          created.onRestore?.(created.edits)
        },
        // As a whole: a setup from one page and a workspace from the other wouldn't fit together.
        adopt: (saved, before) => {
          if (canonicalJson(savedSlot(created)) !== canonicalJson(before)) {
            return
          }
          // A row past the store's cap comes back shrunk, which is no other page's doing.
          const kept = before == null ? null : fitAutomationEditorDraft(before)
          if (kept === undefined || canonicalJson(saved) !== canonicalJson(kept)) {
            const replaced = created.edits ?? {}
            created.edits = editsSchema.safeParse(saved).data ?? null
            created.sent = sentSchema.safeParse(saved).data?.sent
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
    slot.sent = undefined
  }
  slot.row.save(edits ? 'deferred' : 'immediate')
}

/** Saved before the new automation goes out, so the same form can't make a second one after a restart. */
export async function keepSentAutomation(key: string, sent: SentAutomationInput): Promise<void> {
  const slot = slotFor(key)
  // Sent again under the same key, earlier sent forms stay: the computer may have made any of them,
  // while `form` tracks the latest retry so reverting to an earlier form still counts as an edit.
  slot.sent = normalizeSentAutomation(sent, slot.sent)
  slot.row.save('immediate')
  await slot.row.load()
}

/** What the form went out as, also before the app was closed; known once the row is loaded. */
export function readSentAutomation(key: string): SentAutomation | undefined {
  return slotFor(key).sent
}

export function loadAutomationEditorDraft(key: string): Promise<void> {
  return slotFor(key).row.load()
}

/** Loads the row's edits, or `undefined` when device storage could not be read. */
export async function loadAutomationEditorDraftEdits(
  key: string
): Promise<AutomationDraftEdits | null | undefined> {
  const slot = slotFor(key)
  await slot.row.load()
  return slot.row.readable() ? slot.edits : undefined
}

export async function loadSentAutomation(key: string): Promise<SentAutomation | undefined> {
  await loadAutomationEditorDraft(key)
  return readSentAutomation(key)
}

// Discarded edits, and edits the host now holds, must not come back.
export function discardAutomationEditorDraft(key: string): void {
  const slot = slotFor(key)
  slot.dropped ||= slot.row.state() === 'pending'
  saveAutomationEditorDraft(key, null)
  slot.closed = true
}

export function isAutomationEditorDraftClosed(key: string): boolean {
  return slotFor(key).closed
}

export function dropAutomationEditorDraft(
  ...row: Parameters<typeof automationEditorDraftKey>
): void {
  discardAutomationEditorDraft(automationEditorDraftKey(...row))
}
