import { slicePromptDocument } from '../composer/editor/native-chat-prompt-document-text'
import { rebasePaneDraft } from './native-chat-pane-draft-rebase'
import { parseDraftPane } from './native-chat-draft-scope'
import { isStablePaneId } from '../../../../../shared/workspace-layout/stable-pane-id'
import { textLeftAfterSubmission } from '../../../../../shared/native-chat/input/drafts/submitted-draft-text'
import type { UnconfirmedDraftChange } from './native-chat-composer-draft-memory'
import {
  parseStoredNativeChatComposerDraft,
  type StoredNativeChatComposerDraft as Draft
} from './native-chat-composer-draft-storage'

type Previous = number | Draft | (Omit<Draft, 'text'> & { insertAt: number; inserted: string })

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

function parsePrevious(raw: object, shown: Draft) {
  const previous: Record<string, Previous> = {}
  if ('previous' in raw && raw.previous && typeof raw.previous === 'object') {
    for (const [key, value] of Object.entries(raw.previous)) {
      if (typeof value === 'number' && isStablePaneId(key)) {
        previous[key] = value
        continue
      }
      const draft = readPrevious(value, shown)
      if (draft && isStablePaneId(key)) {
        previous[key] = previousRevision(draft, shown)
      }
    }
  }
  return previous
}

export function journalPrevious(
  prior: UnconfirmedDraftChange | undefined,
  shown: Draft,
  historyBudget: number
) {
  const previous: Record<string, Previous> = {}
  while (prior?.transfer) {
    if (prior.draft) {
      const snapshot = previousRevision(prior.draft, shown)
      const size = JSON.stringify(snapshot).length
      // Keep the receipt identity even when large replacements would crowd out the latest input.
      if (size <= historyBudget) {
        previous[prior.transfer.id] = snapshot
        historyBudget -= size
      } else {
        previous[prior.transfer.id] = prior.draft.savedAt
      }
    }
    prior = prior.transfer.previous
  }
  return previous
}

/** A rebased save can include another writer's insertion. Remember its boundaries to reconstruct the original input. */
export function committedPaneRevision(id: string, draft: Draft, input: Draft | null): Draft {
  const edit = input && input !== draft && textLeftAfterSubmission(draft.text, input.text)
  return {
    ...draft,
    paneTransferId: id,
    paneTransferSpan: edit ? [edit.from, edit.to, draft.text.length] : undefined
  }
}

function previousInput(
  previous: [string, Previous] | undefined,
  shown: Draft,
  current: Draft | null
) {
  if (!previous) {
    return shown
  }
  const [id, saved] = previous
  if (typeof saved === 'number') {
    if (current?.paneTransferId !== id) {
      return shown
    }
    if (current.savedAt === saved) {
      return current
    }
    const [from = -1, to = -1, length = -1] = current.paneTransferSpan ?? []
    if (from >= 0 && from <= to && to <= length && length <= current.text.length) {
      const text = current.text.slice(0, from) + current.text.slice(to, length)
      return { ...current, text, document: text === current.text ? current.document : undefined }
    }
    return shown
  }
  return readPrevious(saved, shown) ?? shown
}

export function rebasePrevious(
  previous: [string, Previous] | undefined,
  shown: Draft,
  current: Draft | null,
  next: Draft
): Draft | null {
  const base = previousInput(previous, shown, current)
  const end = current?.paneTransferSpan?.[2]
  // A later writer can append to the rebased record before the move is acknowledged.
  if (
    previous &&
    current?.paneTransferId === previous[0] &&
    end &&
    end > 0 &&
    end < current.text.length
  ) {
    const stored = {
      ...current,
      text: current.text.slice(0, end),
      document: current.document && slicePromptDocument(current.document, 0, end)
    }
    return rebasePaneDraft(stored, current, rebasePaneDraft(base, next, stored))
  }
  return rebasePaneDraft(base, next, current)
}

export type Edit = {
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
  compact?: string[]
}

export function parsePaneTransfer(scope: string, raw: unknown): PaneTransfer | undefined {
  if (!raw || typeof raw !== 'object' || !('from' in raw) || !('shown' in raw)) {
    return
  }
  const { from } = raw
  const leaf = parseDraftPane(scope)?.leafId
  const shown = parseStoredNativeChatComposerDraft(raw.shown)
  if (
    !shown ||
    !leaf ||
    !Array.isArray(from) ||
    !from.length ||
    !from.every(
      (key) => typeof key === 'string' && key !== scope && parseDraftPane(key)?.leafId === leaf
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
  const compact =
    'compact' in raw && Array.isArray(raw.compact)
      ? raw.compact.filter(
          (value) => typeof value === 'string' && (!value || isStablePaneId(value))
        )
      : undefined
  return { id, from, shown, edits, inputs, previous, hadDestination, compact }
}

/** Retry a refused checkpoint with the latest input and revision identities alone. */
export function compactPaneTransfer(transfer: PaneTransfer): PaneTransfer {
  const compact =
    transfer.compact ??
    (transfer.edits ?? []).flatMap((edit) =>
      (edit.submitted ? edit.submitted.includes(null) : !edit.before) ? [edit.creation ?? ''] : []
    )
  const previous = Object.fromEntries(
    Object.entries(transfer.previous ?? {}).map(([id, draft]) => [
      id,
      typeof draft === 'number' ? draft : draft.savedAt
    ])
  )
  return {
    ...transfer,
    compact,
    previous,
    edits: undefined,
    shown: { text: '', images: [], savedAt: 0 }
  }
}
