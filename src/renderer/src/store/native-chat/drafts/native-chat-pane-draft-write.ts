import { textLeftAfterSubmission } from '#shared/native-chat/input/drafts/submitted-draft-text'
import { committedPaneRevision } from './native-chat-pane-draft-revisions'
import { joinPaneDrafts, rebasePaneDraft } from './native-chat-pane-draft-rebase'
import { savedForm } from './native-chat-composer-draft-saved-form'
import {
  capturedPaneEdits,
  hasPendingPaneEdit,
  paneWrites,
  replayedPaneEdits,
  rememberPaneEdit,
  type PendingPaneEdit,
  type ReplayedPaneEdit
} from './native-chat-pane-draft-edits'
import { noteRestoredNativeChatDraft } from './native-chat-draft-attachment-staging'
import {
  deferredRemovals,
  dirtyScopes,
  installNativeChatDraftRecord,
  nextSavedAt,
  notifyScope,
  reconcileRestoredImageChecks,
  records,
  unconfirmed,
  type UnconfirmedDraftChange
} from './native-chat-composer-draft-memory'
import {
  nativeChatComposerDraftStorage,
  parseStoredNativeChatComposerDraft,
  type CopiedPaneDraft,
  type StoredNativeChatComposerDraft as Draft
} from './native-chat-composer-draft-storage'

// The next queued edit is relative to what the user saw before the previous transaction settled.
type WriteKey = CopiedPaneDraft['origin'] | ReplayedPaneEdit
type Revision = { scope: string; input: Draft | null; submittedAt: number; at: number | undefined }
const written = new WeakMap<WriteKey, Revision>()
const pendingWrites = new WeakMap<WriteKey, Revision>()

function latestRevision(key: WriteKey) {
  return pendingWrites.get(key) ?? written.get(key)
}

/** Exclude just the edits another renderer committed since our startup read. */
function replayBase(scope: string, replay: ReplayedPaneEdit, committed: ReadonlySet<string>) {
  let before = replay.before
  let shown = before
  for (const [id, next] of replay.steps) {
    if (committed.has(`${id}:${scope}`)) {
      // A committed text replacement need not include a pending attachment from an earlier step.
      const replaced = !!(shown?.text && next && !textLeftAfterSubmission(next.text, shown.text))
      before = next && rebasePaneDraft(shown, next, before, replaced)
    }
    shown = next
  }
  return before
}

function latestDraft(
  stored: Draft | null,
  local: PendingPaneEdit | undefined,
  receipts: ReadonlySet<string>
): Draft | null {
  if (!hasPendingPaneEdit(local)) {
    return stored
  }
  const before = local.replay
    ? replayBase(local.scope, local.replay, receipts)
    : local.base.before && savedForm(local.base.before)
  return rebasePaneDraft(before, local.draft && savedForm(local.draft), stored)
}

function resolveTransfer(
  scope: string,
  input: Draft | null,
  destination: Draft | null,
  sources: ReadonlyMap<string, unknown>,
  retire: ReadonlyMap<string, CopiedPaneDraft>,
  receipts: ReadonlySet<string>
): Draft | null {
  const last = [...retire.values()].at(-1)
  if (!last) {
    return input
  }
  const previous = latestRevision(last.origin)
  const stored =
    previous && previous.scope !== scope
      ? parseStoredNativeChatComposerDraft(sources.get(previous.scope))
      : destination
  const committed = previous && previous.at === stored?.savedAt
  let incoming: Draft | null = null
  let pending: PendingPaneEdit | undefined
  let shown = committed ? previous.input : last.installed
  let following = false
  for (const [key, copy] of retire) {
    const source = parseStoredNativeChatComposerDraft(sources.get(key))
    const local = key === copy.origin.scope ? copy.origin.pending : pending
    const latest = committed && !following ? source : latestDraft(source, local, receipts)
    if (latest) {
      incoming = incoming ? joinPaneDrafts(latest, incoming) : latest
    }
    // A prior write saw only the earlier destination, before subsequent tabs contributed text.
    following ||= !!committed && previous.scope === key
    if (following && copy.destination) {
      shown = shown ? joinPaneDrafts(copy.destination, shown) : copy.destination
    }
    pending = copy.pendingDestination
  }
  const local =
    !committed && last.origin.scope === scope ? last.origin.pending : last.pendingDestination
  const held = committed && !following ? destination : latestDraft(destination, local, receipts)
  const latest = incoming ? joinPaneDrafts(held, incoming) : held
  return rebasePaneDraft(shown && savedForm(shown), input, latest && savedForm(latest))
}

function resolveReplay(
  scope: string,
  change: UnconfirmedDraftChange,
  replay: ReplayedPaneEdit,
  transferId: string | undefined,
  current: Draft | null,
  committed: ReadonlySet<string>
): Draft | null {
  const everyStepSaved =
    committed.size === replay.steps.size ||
    (replay.steps.size === 1 && current?.paneTransferId === transferId)
  if (everyStepSaved && change.at === replay.at) {
    return current
  }
  const previous = latestRevision(replay)
  const before =
    previous && previous.at === current?.savedAt
      ? previous.input
      : replayBase(scope, replay, committed)
  return rebasePaneDraft(before, change.draft, current)
}

/** Content that differs from the input, or a newer stored copy, needs a later time to win. */
function withWinningSaveTime(
  result: Draft | null,
  input: Draft | null,
  current: Draft | null
): Draft | null {
  if (!result) {
    return null
  }
  const storedIsNewer = current !== null && current.savedAt >= result.savedAt
  if (result === input && !storedIsNewer) {
    return result
  }
  return { ...result, savedAt: nextSavedAt(Math.max(result.savedAt, current?.savedAt ?? 0)) }
}

/** Receipts to look up in storage: those found belong to edits that are already saved. */
function moveReceipts(
  scope: string,
  { retire, transfer }: UnconfirmedDraftChange,
  captured: readonly PendingPaneEdit[]
): string[] {
  const receipts = transfer ? [transfer.id] : []
  for (const key of [scope, ...(retire?.keys() ?? [])]) {
    const history =
      captured.find((edit) => edit.scope === key)?.replay ?? replayedPaneEdits.get(key)
    for (const id of history?.steps.keys() ?? []) {
      receipts.push(`${id}:${key}`)
    }
  }
  return receipts
}

/** A delayed transaction can outlive a return to the source or a newer save. */
function moveWasOvertaken(
  { at, retire }: UnconfirmedDraftChange,
  keys: ReadonlySet<WriteKey>
): boolean {
  return (
    [...(retire ?? [])].some(([from, copy]) => deferredRemovals.get(from)?.pane !== copy) ||
    [...keys].some((key) => (latestRevision(key)?.submittedAt ?? -Infinity) > at)
  )
}

/** Brings the draft on screen up to what was saved, keeping anything typed while the save was out. */
function showSavedDraft(
  scope: string,
  input: Draft | null,
  saved: Draft | null,
  transferId: string | undefined
): void {
  const shown = records.get(scope)
  const editedSince = dirtyScopes.has(scope)
  if (saved === input) {
    if (transferId && shown && saved && !editedSince) {
      installNativeChatDraftRecord(scope, { ...shown, paneTransferId: transferId })
    }
    return
  }
  const clearedSince = !shown && input && !editedSince
  if (deferredRemovals.has(scope) || clearedSince) {
    return
  }
  const updated = editedSince ? rebasePaneDraft(input, shown ?? null, saved) : saved
  const next = updated && transferId ? { ...updated, paneTransferId: transferId } : updated
  if (next) {
    if (editedSince) {
      rememberPaneEdit(scope, next, saved ?? undefined)
    }
    noteRestoredNativeChatDraft(scope, next)
  }
  reconcileRestoredImageChecks(scope, next?.images ?? [], shown?.images ?? [])
  installNativeChatDraftRecord(scope, next ?? undefined)
  notifyScope(scope)
}

/** Saves a moved or replayed pane draft on top of whatever other windows stored meanwhile, then shows the outcome. */
export async function writeMovedPaneDraft(
  scope: string,
  change: UnconfirmedDraftChange,
  replay?: ReplayedPaneEdit
): Promise<void> {
  const { draft: input, retire } = change
  const captured = capturedPaneEdits(retire)
  const earlier = captured
    .flatMap(({ submitted, base }) => [base.settled, submitted && paneWrites.get(submitted)])
    .filter((write) => write !== undefined)
  if (earlier.length) {
    await Promise.all(earlier)
  }
  const transferId = change.transfer?.id ?? (replay && [...replay.steps.keys()].at(-1))
  const keys = new Set<WriteKey>(replay ? [replay] : [])
  for (const copy of retire?.values() ?? []) {
    keys.add(copy.origin)
  }
  const revision: Revision = { scope, input, submittedAt: change.at, at: undefined }
  let result = input
  let superseded = false
  try {
    await nativeChatComposerDraftStorage().update(
      scope,
      (stored, sources, committed) => {
        if (moveWasOvertaken(change, keys)) {
          superseded = true
          return undefined
        }
        const current = parseStoredNativeChatComposerDraft(stored)
        if (retire) {
          result = resolveTransfer(scope, input, current, sources, retire, committed)
        } else if (replay) {
          result = resolveReplay(scope, change, replay, transferId, current, committed)
        }
        result = withWinningSaveTime(result, input, current)
        revision.at = result?.savedAt
        for (const key of keys) {
          pendingWrites.set(key, revision)
        }
        // A rebase can advance savedAt before a crash interrupts the journal acknowledgement.
        return result && transferId ? committedPaneRevision(transferId, result, input) : result
      },
      retire?.keys(),
      moveReceipts(scope, change, captured)
    )
    if (superseded) {
      return
    }
    for (const key of keys) {
      written.set(key, revision)
    }
  } finally {
    for (const key of keys) {
      if (pendingWrites.get(key) === revision) {
        pendingWrites.delete(key)
      }
    }
  }
  if (unconfirmed.get(scope) === change) {
    showSavedDraft(scope, input, result, transferId)
  }
}
