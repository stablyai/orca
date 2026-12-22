import { joinPaneDrafts, rebasePaneDraft } from './native-chat-pane-draft-rebase'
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
  CopiedPaneDraft['origin'],
  { scope: string; input: Draft | null; at: number | undefined }
>()

function latestDraft(stored: Draft | null, local?: Draft): Draft | null {
  return local && (!stored || local.savedAt > stored.savedAt) ? local : stored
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
  let pending: Draft | undefined
  for (const [key, copy] of retire) {
    const source = parseStoredNativeChatComposerDraft(sources.get(key))
    const local = key === copy.origin.scope ? copy.origin.pending : pending
    const latest = committed ? source : latestDraft(source, local)
    if (latest) {
      incoming = incoming ? joinPaneDrafts(latest, incoming) : latest
    }
    pending = copy.pendingDestination
  }
  const local = last.origin.scope === scope ? last.origin.pending : last.pendingDestination
  const held = committed ? destination : latestDraft(destination, local)
  const latest = incoming ? joinPaneDrafts(held, incoming) : held
  return rebasePaneDraft(committed ? previous.input : last.installed, input, latest)
}

export async function writeMovedPaneDraft(
  scope: string,
  change: UnconfirmedDraftChange,
  retire: ReadonlyMap<string, CopiedPaneDraft>
): Promise<void> {
  const input = change.draft
  let result = input
  await nativeChatComposerDraftStorage().update(
    scope,
    (stored, sources) => {
      result = resolveTransfer(
        scope,
        input,
        parseStoredNativeChatComposerDraft(stored),
        sources,
        retire
      )
      if (result && result !== input) {
        result = { ...result, savedAt: nextSavedAt(result.savedAt) }
      }
      for (const copy of retire.values()) {
        written.set(copy.origin, { scope, input, at: result?.savedAt })
      }
      return result
    },
    retire.keys()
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
