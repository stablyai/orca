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
type Revision = { scope: string; input: Draft | null; at: number | undefined }
const written = new WeakMap<WriteKey, Revision>()
const pendingWrites = new WeakMap<WriteKey, Revision>()

function latestRevision(key: WriteKey) {
  return pendingWrites.get(key) ?? written.get(key)
}

function latestDraft(stored: Draft | null, local?: PendingPaneEdit): Draft | null {
  return hasPendingPaneEdit(local)
    ? rebasePaneDraft(
        local.base.before && savedForm(local.base.before),
        savedForm(local.draft),
        stored
      )
    : stored
}

function resolveTransfer(
  scope: string,
  input: Draft | null,
  destination: Draft | null,
  sources: ReadonlyMap<string, unknown>,
  retire: ReadonlyMap<string, CopiedPaneDraft>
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
    const latest = committed && !following ? source : latestDraft(source, local)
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
  const held = committed && !following ? destination : latestDraft(destination, local)
  const latest = incoming ? joinPaneDrafts(held, incoming) : held
  return rebasePaneDraft(shown && savedForm(shown), input, latest && savedForm(latest))
}

export async function writeMovedPaneDraft(
  scope: string,
  change: UnconfirmedDraftChange,
  replay?: ReplayedPaneEdit
): Promise<void> {
  const { draft: input, retire } = change
  const earlier = capturedPaneEdits(retire)
    .flatMap(({ submitted, base }) => [base.settled, submitted && paneWrites.get(submitted)])
    .filter((write) => write !== undefined)
  if (earlier.length) {
    await Promise.all(earlier)
  }
  let result = input
  const transferId = change.transfer?.id ?? replay?.ids.at(-1)
  const receipts = change.transfer ? [change.transfer.id] : []
  for (const key of [scope, ...(retire?.keys() ?? [])]) {
    for (const id of replayedPaneEdits.get(key)?.ids ?? []) {
      receipts.push(`${id}:${key}`)
    }
  }
  const keys = new Set<WriteKey>(replay ? [replay] : [])
  for (const copy of retire?.values() ?? []) {
    keys.add(copy.origin)
  }
  const revision: Revision = { scope, input, at: undefined }
  let superseded = false
  try {
    await nativeChatComposerDraftStorage().update(
      scope,
      (stored, sources, committed) => {
        // A return to a previous tab cancels its retirement, even for a queued transaction.
        if (
          retire &&
          [...retire].some(([from, copy]) => deferredRemovals.get(from)?.pane !== copy)
        ) {
          superseded = true
          return undefined
        }
        const current = parseStoredNativeChatComposerDraft(stored)
        if (retire) {
          result = resolveTransfer(scope, input, current, sources, retire)
        } else if (replay) {
          const previous = latestRevision(replay)
          const before =
            previous && previous.at === current?.savedAt ? previous.input : replay.before
          result =
            (committed || (replay.ids.length === 1 && current?.paneTransferId === transferId)) &&
            change.at === replay.at
              ? current
              : rebasePaneDraft(before, input, current)
        }
        if (result && (result !== input || (current && current.savedAt >= result.savedAt))) {
          result = {
            ...result,
            savedAt: nextSavedAt(Math.max(result.savedAt, current?.savedAt ?? 0))
          }
        }
        revision.at = result?.savedAt
        for (const key of keys) {
          pendingWrites.set(key, revision)
        }
        // A rebase can advance savedAt before a crash interrupts the journal acknowledgement.
        return result && transferId ? { ...result, paneTransferId: transferId } : result
      },
      retire?.keys(),
      receipts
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
  if (unconfirmed.get(scope) !== change) {
    return
  }
  const current = records.get(scope)
  if (result === input) {
    if (transferId && current && result && !dirtyScopes.has(scope)) {
      installNativeChatDraftRecord(scope, { ...current, paneTransferId: transferId })
    }
    return
  }
  if (deferredRemovals.has(scope) || (!current && input && !dirtyScopes.has(scope))) {
    return
  }
  const updated = dirtyScopes.has(scope) ? rebasePaneDraft(input, current ?? null, result) : result
  const next = updated && transferId ? { ...updated, paneTransferId: transferId } : updated
  if (next) {
    if (dirtyScopes.has(scope)) {
      rememberPaneEdit(scope, next, result ?? undefined)
    }
    noteRestoredNativeChatDraft(scope, next)
  }
  reconcileRestoredImageChecks(scope, next?.images ?? [], current?.images ?? [])
  installNativeChatDraftRecord(scope, next ?? undefined)
  notifyScope(scope)
}
