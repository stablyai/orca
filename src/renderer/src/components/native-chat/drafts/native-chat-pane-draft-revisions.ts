import { isStablePaneId } from '../../../../../shared/workspace-layout/stable-pane-id'
import { textLeftAfterSubmission } from '../../../../../shared/native-chat/input/drafts/submitted-draft-text'
import type { UnconfirmedDraftChange } from './native-chat-composer-draft-memory'
import {
  parseStoredNativeChatComposerDraft,
  type StoredNativeChatComposerDraft as Draft
} from './native-chat-composer-draft-storage'

export type Previous =
  | number
  | Draft
  | (Omit<Draft, 'text'> & { insertAt: number; inserted: string })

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

export function parsePrevious(raw: object, shown: Draft) {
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

export function previousInput(
  previous: [string, Previous] | undefined,
  shown: Draft,
  current: Draft | null
) {
  if (!previous) {
    return shown
  }
  const [id, saved] = previous
  if (typeof saved === 'number') {
    return current?.paneTransferId === id && current.savedAt === saved ? current : shown
  }
  return readPrevious(saved, shown) ?? shown
}
