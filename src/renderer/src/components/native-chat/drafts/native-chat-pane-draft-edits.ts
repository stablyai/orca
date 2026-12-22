import { parsePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import {
  dirtyScopes,
  hasLocalChange,
  unconfirmed,
  type UnconfirmedDraftChange
} from './native-chat-composer-draft-memory'
import type { StoredNativeChatComposerDraft as Draft } from './native-chat-composer-draft-storage'
import { nativeChatDraftScopeSupportsStagedRemoteUploads } from './native-chat-draft-scope'

export type PendingPaneEdit = {
  scope: string
  before: Draft | null
  draft: Draft
  submitted?: UnconfirmedDraftChange
}
export type ReplayedPaneEdit = { before: Draft | null; at: number }
export const replayedPaneEdits = new Map<string, ReplayedPaneEdit>()
export const failedPaneWrites = new WeakSet<UnconfirmedDraftChange>()
export const paneWrites = new WeakMap<UnconfirmedDraftChange, Promise<boolean>>()

const originals = new WeakMap<Draft, Draft | null>()

/** Only the draft before a run of deferred edits matters, never the intermediate keystrokes. */
export function rememberPaneEdit(scope: string, draft: Draft, before?: Draft): void {
  if (nativeChatDraftScopeSupportsStagedRemoteUploads(scope) || !parsePaneKey(scope)) {
    return
  }
  const original = before && dirtyScopes.has(scope) ? originals.get(before) : undefined
  if (before) {
    originals.delete(before)
  }
  originals.set(draft, original === undefined ? (before ?? null) : original)
}

export function pendingPaneEdit(scope: string, draft?: Draft): PendingPaneEdit | undefined {
  if (!draft || !hasLocalChange(scope)) {
    return
  }
  const replay = replayedPaneEdits.get(scope)
  return {
    scope,
    draft,
    before: replay ? replay.before : (originals.get(draft) ?? null),
    submitted: dirtyScopes.has(scope) ? undefined : unconfirmed.get(scope)
  }
}

/** A write already issued runs before the move transaction. A missing record can be a later clear. */
export function hasPendingPaneEdit(edit?: PendingPaneEdit): edit is PendingPaneEdit {
  return !!edit && (!edit.submitted || failedPaneWrites.has(edit.submitted))
}

export function capturedPaneEdits(retire: UnconfirmedDraftChange['retire']): PendingPaneEdit[] {
  const edits = new Set<PendingPaneEdit>()
  for (const copy of retire?.values() ?? []) {
    if (copy.origin.pending) {
      edits.add(copy.origin.pending)
    }
    if (copy.pendingDestination) {
      edits.add(copy.pendingDestination)
    }
  }
  return [...edits]
}
