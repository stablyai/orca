import { parsePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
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

type Edit = { scope: string; before: Draft | null; draft: Draft }
export type PaneTransfer = { from: string[]; shown: Draft; edits?: Edit[] }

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
          before: parseStoredNativeChatComposerDraft(value.before)
        })
      }
    }
  }
  return { from, shown, edits }
}

/** Submitted saves precede the move. Only edits still in memory belong in its recovery record. */
export function paneTransferToJournal(
  change: UnconfirmedDraftChange,
  submitted: Map<string, number>
): PaneTransfer | 'unchanged' | undefined {
  const { draft, at, retire } = change
  if (!retire) {
    return
  }
  const edits: Edit[] = []
  for (const local of capturedPaneEdits(retire)) {
    const { scope, before, draft: input } = local
    if (!hasPendingPaneEdit(local)) {
      submitted.set(scope, input.savedAt)
      continue
    }
    const saved = savedForm(input)
    if (saved) {
      edits.push({ scope, draft: saved, before: before && savedForm(before) })
    }
  }
  const shown = [...retire.values()].at(-1)?.installed
  if (!shown || !draft || 'unsavedText' in shown) {
    return
  }
  if (shown.savedAt === at && !edits.length) {
    return 'unchanged'
  }
  return { from: [...retire.keys()], shown, edits }
}

export function replayPendingPaneEdits(
  drafts: Map<string, Draft | null>,
  changed: Set<string>,
  edits?: readonly Edit[]
): void {
  for (const { scope, before, draft } of edits ?? []) {
    const original = drafts.get(scope) ?? null
    const result = rebasePaneDraft(before, draft, original)
    if (!replayedPaneEdits.has(scope)) {
      replayedPaneEdits.set(scope, { before: original, at: draft.savedAt })
    }
    drafts.set(scope, result)
    changed.add(scope)
  }
}
