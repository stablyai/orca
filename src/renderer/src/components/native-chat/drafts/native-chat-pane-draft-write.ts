import { joinPaneDrafts, rebasePaneDraft } from './native-chat-pane-draft-rebase'
import { savedForm } from './native-chat-composer-draft-saved-form'
import {
  capturedPaneEdits,
  hasPendingPaneEdit,
  paneWrites,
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
const written = new WeakMap<
  CopiedPaneDraft['origin'] | ReplayedPaneEdit,
  { scope: string; input: Draft | null; at: number | undefined }
>()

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
  const previous = written.get(last.origin)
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
  await nativeChatComposerDraftStorage().update(
    scope,
    (stored, sources) => {
      const current = parseStoredNativeChatComposerDraft(stored)
      if (retire) {
        result = resolveTransfer(scope, input, current, sources, retire)
      } else if (replay) {
        const previous = written.get(replay)
        const before = previous && previous.at === current?.savedAt ? previous.input : replay.before
        result = rebasePaneDraft(before, input, current)
      }
      if (result && result !== input) {
        result = { ...result, savedAt: nextSavedAt(result.savedAt) }
      }
      const revision = { scope, input, at: result?.savedAt }
      if (replay) {
        written.set(replay, revision)
      }
      for (const copy of retire?.values() ?? []) {
        written.set(copy.origin, revision)
      }
      // A rebase can advance savedAt before a crash interrupts the journal acknowledgement.
      return result && change.transfer ? { ...result, paneTransferId: change.transfer.id } : result
    },
    retire?.keys()
  )
  if (result === input || unconfirmed.get(scope) !== change) {
    return
  }
  const current = records.get(scope)
  if (deferredRemovals.has(scope) || (!current && input && !dirtyScopes.has(scope))) {
    return
  }
  const next = dirtyScopes.has(scope) ? rebasePaneDraft(input, current ?? null, result) : result
  if (next) {
    noteRestoredNativeChatDraft(scope, next)
  }
  reconcileRestoredImageChecks(scope, next?.images ?? [], current?.images ?? [])
  installNativeChatDraftRecord(scope, next ?? undefined)
  notifyScope(scope)
}
