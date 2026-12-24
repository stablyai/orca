import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import { parsePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import {
  dirtyScopes,
  hasLocalChange,
  unconfirmed,
  type UnconfirmedDraftChange
} from './native-chat-composer-draft-memory'
import type { StoredNativeChatComposerDraft as Draft } from './native-chat-composer-draft-storage'
import { nativeChatDraftScopeSupportsStagedRemoteUploads } from './native-chat-draft-scope'

type EditBase = {
  before: Draft | null
  creation?: string
  settled?: Promise<void>
  predecessor?: EditBase
}
export type PendingPaneEdit = {
  scope: string
  base: EditBase
  replay?: ReplayedPaneEdit
  draft: Draft | null
  submitted?: UnconfirmedDraftChange
}
export type ReplayedPaneEdit = {
  before: Draft | null
  at: number
  steps: Map<string, Draft | null>
  cleared: boolean
}
export const replayedPaneEdits = new Map<string, ReplayedPaneEdit>()
export const failedPaneWrites = new WeakSet<UnconfirmedDraftChange>()
export const paneWrites = new WeakMap<UnconfirmedDraftChange, Promise<boolean>>()

const originals = new WeakMap<Draft, EditBase>()

/** A missing first save and a successful save followed by a clear both leave an empty address. */
export function firstPaneDraftWrite(record?: Draft): string | undefined {
  const base = record && originals.get(record)
  if (base && !base.before) {
    base.creation = createNonSecureContextUuid()
    return base.creation
  }
  return undefined
}

/** Only the draft before a run of deferred edits matters, never the intermediate keystrokes. */
export function rememberPaneEdit(scope: string, draft: Draft, before?: Draft): void {
  if (nativeChatDraftScopeSupportsStagedRemoteUploads(scope) || !parsePaneKey(scope)) {
    return
  }
  const original = before && originals.get(before)
  if (before) {
    originals.delete(before)
  }
  if (original && dirtyScopes.has(scope)) {
    originals.set(draft, original)
    return
  }
  const base: EditBase = { before: before ?? null }
  const prior = unconfirmed.get(scope)
  const issued = prior && paneWrites.get(prior)
  if (original && issued) {
    // If an earlier save fails, include its changes in this edit as well.
    base.predecessor = original
    base.settled = issued.then(async (saved) => {
      if (!saved) {
        await original.settled
        base.before = original.before
      }
      base.settled = undefined
      base.predecessor = undefined
    })
  }
  originals.set(draft, base)
}

export function pendingPaneEdit(scope: string, draft?: Draft): PendingPaneEdit | undefined {
  const replay = replayedPaneEdits.get(scope)
  // A frame can arrive while the destination's recovery clear is still waiting to commit.
  if ((!draft && !replay?.cleared) || !hasLocalChange(scope)) {
    return
  }
  return {
    scope,
    draft: draft ?? null,
    replay,
    base: replay ?? (draft && originals.get(draft)) ?? { before: null },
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
