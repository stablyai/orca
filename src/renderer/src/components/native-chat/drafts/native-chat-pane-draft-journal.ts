import type { NativeChatComposerDraftJournalSnapshot } from './native-chat-composer-draft-journal'
import { isStablePaneId, parsePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import { textLeftAfterSubmission } from '../../../../../shared/native-chat/input/drafts/submitted-draft-text'
import { savedForm } from './native-chat-composer-draft-saved-form'
import type { UnconfirmedDraftChange } from './native-chat-composer-draft-memory'
import {
  parseStoredNativeChatComposerDraft,
  type StoredNativeChatComposerDraft as Draft
} from './native-chat-composer-draft-storage'
import {
  capturedPaneEdits,
  hasPendingPaneEdit,
  replayedPaneEdits
} from './native-chat-pane-draft-edits'
import { rebasePaneDraft } from './native-chat-pane-draft-rebase'

type Edit = { scope: string; before: Draft | null; draft: Draft; fallback?: Draft | null }
type Previous = Draft | (Omit<Draft, 'text'> & { insertAt: number; inserted: string })
export type PaneTransfer = {
  id: string
  from: string[]
  shown: Draft
  edits?: Edit[]
  previous?: Record<string, Previous>
  hadDestination?: boolean
  cleared?: Record<string, number | undefined>
}

/** Pending keystrokes can share a large pasted prompt. Keep one copy of its text. */
function previousRevision(draft: Draft, shown: Draft): Previous {
  const { text, ...fields } = draft
  const edit = textLeftAfterSubmission(text, shown.text)
  return edit && edit.text.length + 32 < text.length
    ? { ...fields, insertAt: edit.from, inserted: edit.text }
    : draft
}

function readPrevious(value: unknown, shown: Draft): Draft | null {
  if (value && typeof value === 'object' && 'insertAt' in value && 'inserted' in value) {
    const { insertAt, inserted } = value
    if (
      typeof insertAt !== 'number' ||
      !Number.isInteger(insertAt) ||
      insertAt < 0 ||
      insertAt > shown.text.length ||
      typeof inserted !== 'string'
    ) {
      return null
    }
    const text = shown.text.slice(0, insertAt) + inserted + shown.text.slice(insertAt)
    return parseStoredNativeChatComposerDraft({ ...value, text })
  }
  return parseStoredNativeChatComposerDraft(value)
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
  const cleared =
    'cleared' in raw && raw.cleared && typeof raw.cleared === 'object'
      ? Object.fromEntries(Object.entries(raw.cleared).filter(([, at]) => typeof at === 'number'))
      : undefined
  const previous: Record<string, Previous> = {}
  if ('previous' in raw && raw.previous && typeof raw.previous === 'object') {
    for (const [key, value] of Object.entries(raw.previous)) {
      const draft = readPrevious(value, shown)
      if (draft && isStablePaneId(key)) {
        previous[key] = previousRevision(draft, shown)
      }
    }
  }
  const hadDestination = 'hadDestination' in raw && raw.hadDestination === true
  return { id, from, shown, edits, cleared, previous, hadDestination }
}

/** Submitted saves precede the move. Only edits still in memory belong in its recovery record. */
export function paneTransferToJournal(
  scopeKey: string,
  change: UnconfirmedDraftChange,
  submitted: Map<string, number>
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
    if (!hasPendingPaneEdit(local)) {
      submitted.set(scope, input.savedAt)
      continue
    }
    const saved = savedForm(input)
    if (saved) {
      let base = local.base.predecessor
      while (base?.predecessor) {
        base = base.predecessor
      }
      const fallback = base?.before && savedForm(base.before)
      edits.push({ scope, draft: saved, before: before && savedForm(before), fallback })
    }
  }
  const last = [...retire.values()].at(-1)
  if (!last || (draft && last.installed.savedAt === at && !edits.length)) {
    return 'unchanged'
  }
  const shown = savedForm(last.installed) ?? { text: '', images: [], savedAt: at }
  const move = { id: change.transfer.id, from: [...retire.keys()], shown }
  if (draft) {
    const previous: Record<string, Previous> = {}
    for (let prior = change.transfer.previous; prior; prior = prior.transfer?.previous) {
      if (prior.transfer && prior.draft) {
        previous[prior.transfer.id] = previousRevision(prior.draft, shown)
      }
    }
    return { ...move, edits, previous, hadDestination: !!last.destination }
  }
  const cleared: Record<string, number | undefined> = { [scopeKey]: last.destination?.savedAt }
  for (const [key, copy] of retire) {
    cleared[key] = copy.sourceAt
  }
  for (const edit of edits) {
    cleared[edit.scope] = edit.before?.savedAt
  }
  return { ...move, cleared }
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
          before && before.savedAt !== transfer.cleared?.[scope]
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
    for (const edit of transfer.edits ?? []) {
      const scope = moved && !transfer.hadDestination ? destination : edit.scope
      if (applied(scope)) {
        continue
      }
      const original = drafts.get(scope) ?? null
      const { before, fallback } = edit
      const base =
        fallback !== undefined && original?.savedAt !== before?.savedAt ? fallback : before
      write(scope, rebasePaneDraft(base, edit.draft, original))
    }
  }
  const scope = transfer.from.find((key) => drafts.get(key) || applied(key)) ?? destination
  if (!applied(scope)) {
    const current = drafts.get(scope) ?? null
    const before = previous && readPrevious(previous[1], transfer.shown)
    const result = rebasePaneDraft(before ?? transfer.shown, entry.draft, current)
    write(scope, result && { ...result, savedAt: at })
  }
  return pending
}
