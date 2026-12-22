import type { NativeChatComposerDraftJournalSnapshot } from './native-chat-composer-draft-journal'
import { isStablePaneId, parsePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import {
  journalPrevious,
  parsePrevious,
  previousInput,
  type Previous
} from './native-chat-pane-draft-revisions'
import { savedForm } from './native-chat-composer-draft-saved-form'
import type { UnconfirmedDraftChange } from './native-chat-composer-draft-memory'
import {
  parseStoredNativeChatComposerDraft,
  type StoredNativeChatComposerDraft as Draft
} from './native-chat-composer-draft-storage'
import {
  capturedPaneEdits,
  failedPaneWrites,
  paneWrites,
  replayedPaneEdits
} from './native-chat-pane-draft-edits'
import { rebasePaneDraft } from './native-chat-pane-draft-rebase'

type Edit = {
  scope: string
  before: Draft | null
  draft: Draft
  fallback?: Draft | null
  submitted?: (number | null)[]
  creation?: string
}
export type PaneTransfer = {
  id: string
  from: string[]
  shown: Draft
  edits?: Edit[]
  previous?: Record<string, Previous>
  hadDestination?: boolean
  inputs?: Record<string, number[]>
}

export function parsePaneTransfer(scope: string, raw: unknown): PaneTransfer | undefined {
  if (!raw || typeof raw !== 'object' || !('from' in raw) || !('shown' in raw)) {
    return
  }
  const { from } = raw
  const leaf = parsePaneKey(scope)?.leafId
  const shown = parseStoredNativeChatComposerDraft(raw.shown)
  if (
    !shown ||
    !leaf ||
    !Array.isArray(from) ||
    !from.length ||
    !from.every(
      (key) => typeof key === 'string' && key !== scope && parsePaneKey(key)?.leafId === leaf
    )
  ) {
    return
  }
  const edits: Edit[] = []
  if ('edits' in raw && Array.isArray(raw.edits)) {
    for (const value of raw.edits) {
      if (!value || (value.scope !== scope && !from.includes(value.scope))) {
        continue
      }
      const draft = parseStoredNativeChatComposerDraft(value.draft)
      if (draft) {
        edits.push({
          scope: value.scope,
          draft,
          creation:
            typeof value.creation === 'string' && isStablePaneId(value.creation)
              ? value.creation
              : undefined,
          submitted: Array.isArray(value.submitted)
            ? value.submitted.filter((at: unknown) => typeof at === 'number' || at === null)
            : undefined,
          fallback:
            'fallback' in value ? parseStoredNativeChatComposerDraft(value.fallback) : undefined,
          before: parseStoredNativeChatComposerDraft(value.before)
        })
      }
    }
  }
  const id =
    'id' in raw && typeof raw.id === 'string' && isStablePaneId(raw.id) ? raw.id : undefined
  if (!id) {
    return
  }
  const inputs: Record<string, number[]> = {}
  const rawInputs = 'inputs' in raw ? raw.inputs : 'cleared' in raw && raw.cleared
  if (rawInputs && typeof rawInputs === 'object') {
    for (const [key, values] of Object.entries(rawInputs)) {
      if (key === scope || from.includes(key)) {
        inputs[key] = (Array.isArray(values) ? values : [values]).filter(
          (at) => typeof at === 'number'
        )
      }
    }
  }
  const previous = parsePrevious(raw, shown)
  const hadDestination = 'hadDestination' in raw && raw.hadDestination === true
  return { id, from, shown, edits, inputs, previous, hadDestination }
}

/** A save can be waiting for storage when the pane leaves its previous address. */
export function paneTransferToJournal(
  scopeKey: string,
  change: UnconfirmedDraftChange,
  historyBudget: number
): PaneTransfer | 'unchanged' | undefined {
  const { draft, at, retire } = change
  if (!retire || !change.transfer) {
    return
  }
  const edits: Edit[] = []
  for (const local of capturedPaneEdits(retire)) {
    const {
      scope,
      base: { before },
      draft: input
    } = local
    const issued =
      local.submitted && !failedPaneWrites.has(local.submitted) ? local.submitted : undefined
    if (issued && !paneWrites.has(issued)) {
      continue
    }
    const saved = input && savedForm(input)
    if (saved) {
      const submitted = issued ? [before?.savedAt ?? null] : undefined
      let base = local.base
      while (base.predecessor) {
        base = base.predecessor
        submitted?.push(base.before?.savedAt ?? null)
      }
      if (submitted) {
        edits.push({
          scope,
          draft: saved,
          before: null,
          submitted,
          creation: base.creation
        })
      } else {
        const fallback = base === local.base ? undefined : base.before && savedForm(base.before)
        edits.push({ scope, draft: saved, before: before && savedForm(before), fallback })
      }
    }
  }
  const last = [...retire.values()].at(-1)
  if (!last || (draft && last.installed.savedAt === at && !edits.length)) {
    return 'unchanged'
  }
  const shown = savedForm(last.installed) ?? { text: '', images: [], savedAt: at }
  const from = [...retire.keys()]
  const inputs: Record<string, number[]> = {}
  for (const [i, key] of from.entries()) {
    const copy = retire.get(key)!
    inputs[key] ??= [copy.sourceAt]
    if (copy.destination) {
      inputs[from[i + 1] ?? scopeKey] = [copy.destination.savedAt]
    }
  }
  for (const edit of edits) {
    const versions = [
      edit.draft.savedAt,
      edit.before?.savedAt,
      edit.fallback?.savedAt,
      ...(edit.submitted ?? [])
    ]
    inputs[edit.scope] = versions.filter((v) => typeof v === 'number')
  }
  const move = { id: change.transfer.id, from, shown, inputs }
  if (!draft) {
    return move
  }
  const previous = journalPrevious(change.transfer.previous, shown, historyBudget)
  return { ...move, edits, previous, hadDestination: !!last.destination }
}

// An ordinary clear or a later transfer can outlive a crash between commit and journal pruning.
export function expiredPaneDraftReceipts(
  receipts: ReadonlyMap<string, number>,
  journal: NativeChatComposerDraftJournalSnapshot
): string[] {
  const held = new Set<string>()
  for (const entry of journal) {
    if ('transfer' in entry && entry.transfer) {
      held.add(entry.transfer.id)
      for (const edit of entry.transfer.edits ?? []) {
        if (edit.creation) {
          held.add(edit.creation)
        }
      }
      for (const id of Object.keys(entry.transfer.previous ?? {})) {
        held.add(id)
      }
    }
  }
  // Leave recent writes alone while other renderers may still be checkpointing them.
  const before = Date.now() - 24 * 60 * 60 * 1000
  return [...receipts]
    .filter(([key, at]) => at < before && !held.has(key.split(':', 1)[0]!))
    .map(([key]) => key)
}

type TransferEntry = { scopeKey: string; at: number; draft: Draft | null }

/** A live move commits all addresses at once. Recovery can commit each address separately. */
export function replayPaneTransfer(
  entry: TransferEntry,
  transfer: PaneTransfer,
  drafts: Map<string, Draft | null>,
  changed: Set<string>,
  removedAt: Map<string, number>,
  receipts: ReadonlyMap<string, number>
): boolean {
  const { scopeKey: destination, at } = entry
  const target = drafts.get(destination)
  const { id } = transfer
  const applied = (scope: string) =>
    receipts.has(`${id}:${scope}`) || (removedAt.get(scope) ?? -Infinity) >= at
  if (receipts.has(id) || (target?.paneTransferId === id && !applied(destination))) {
    return false
  }
  let pending = false
  const write = (scope: string, next: Draft | null) => {
    // One write can contain edits from several windows' pending transfers.
    const steps = replayedPaneEdits.get(scope)?.steps ?? new Map<string, Draft | null>()
    steps.set(id, next)
    replayedPaneEdits.set(scope, {
      before: null,
      at: next?.savedAt ?? at,
      cleared: !next,
      steps
    })
    if (!next) {
      removedAt.set(scope, at)
    }
    drafts.set(scope, next)
    changed.add(scope)
    pending = true
  }
  if (!entry.draft) {
    for (const scope of [...transfer.from, destination]) {
      if (!applied(scope)) {
        const before = drafts.get(scope)
        write(
          scope,
          before && !transfer.inputs?.[scope]?.includes(before.savedAt)
            ? rebasePaneDraft(transfer.shown, null, before)
            : null
        )
      }
    }
    return pending
  }
  const previous = Object.entries(transfer.previous ?? {}).find(
    ([key]) => key === target?.paneTransferId || receipts.has(key)
  )
  const moved = target && !transfer.from.some((scope) => drafts.get(scope))
  if (!previous) {
    // A replacement can span both halves of the combined input.
    const inputs = Object.entries(transfer.inputs ?? {})
    if (
      inputs.length > 1 &&
      transfer.from[0] &&
      transfer.inputs?.[transfer.from[0]] &&
      inputs.every(
        ([scope, versions]) =>
          applied(scope) || versions.includes(drafts.get(scope)?.savedAt ?? -Infinity)
      )
    ) {
      for (const [scope] of inputs) {
        if (!applied(scope)) {
          write(scope, scope === transfer.from[0] ? entry.draft : null)
        }
      }
      return pending
    }
    for (const edit of transfer.edits ?? []) {
      const scope = moved && !transfer.hadDestination ? destination : edit.scope
      if (applied(scope)) {
        continue
      }
      const original = drafts.get(scope) ?? null
      if (edit.submitted) {
        // The save either committed first or gave way to a later write or clear.
        if (
          edit.submitted.includes(original?.savedAt ?? null) &&
          (original || !edit.creation || !receipts.has(edit.creation))
        ) {
          write(scope, edit.draft)
        }
        continue
      }
      const { before, fallback } = edit
      const base =
        fallback !== undefined && original?.savedAt !== before?.savedAt ? fallback : before
      write(scope, rebasePaneDraft(base, edit.draft, original))
    }
  }
  const scope = transfer.from.find((key) => drafts.get(key) || applied(key)) ?? destination
  if (!applied(scope)) {
    const current = drafts.get(scope) ?? null
    const before = previousInput(previous, transfer.shown, current)
    const result = rebasePaneDraft(before, entry.draft, current)
    write(scope, result && { ...result, savedAt: at })
  }
  return pending
}
