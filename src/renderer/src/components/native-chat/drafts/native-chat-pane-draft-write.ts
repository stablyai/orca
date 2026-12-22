import { appendPromptDocumentText } from '../composer/editor/native-chat-prompt-document-text'
import { noteRestoredNativeChatDraft } from './native-chat-draft-attachment-staging'
import {
  nativeChatComposerDraftLeftAfterSend,
  sameNativeChatComposerDraftDocument,
  sameNativeChatComposerDraftImages
} from './native-chat-composer-draft-comparison'
import {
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
  CopiedPaneDraft,
  { scope: string; input: Draft; at: number | undefined }
>()

function rebase(base: Draft, input: Draft, latest: Draft | null): Draft | null {
  if (
    base === latest ||
    (latest &&
      base.text === latest.text &&
      sameNativeChatComposerDraftDocument(base.document, latest.document) &&
      sameNativeChatComposerDraftImages(base.images, latest.images) &&
      base.targetSelection === latest.targetSelection)
  ) {
    return input
  }
  const extra = nativeChatComposerDraftLeftAfterSend(input, base)
  if (!extra) {
    return input
  }
  const added = extra.images.filter((image) => !latest?.images.some(({ id }) => id === image.id))
  const kept =
    latest?.images.filter(
      (image) =>
        !base.images.some(({ id }) => id === image.id) ||
        input.images.some(({ id }) => id === image.id)
    ) ?? []
  const targetSelection =
    input.targetSelection === base.targetSelection ? latest?.targetSelection : input.targetSelection
  const before = latest?.text ?? ''
  const text = before ? before + extra.text : extra.text.replace(/^\n\n/, '')
  const images = [...kept, ...added]
  if (!text && !images.length && !targetSelection) {
    return null
  }
  return {
    ...latest,
    owner: input.owner ?? latest?.owner,
    text,
    images,
    targetSelection,
    document: appendPromptDocumentText(latest?.document, before, text),
    pastedTextFiles: { ...latest?.pastedTextFiles, ...extra.pastedTextFiles },
    savedAt: nextSavedAt(latest?.savedAt)
  }
}

function applyLatest(copy: CopiedPaneDraft, input: Draft, latest: Draft | null): Draft | null {
  if (input.savedAt === copy.installedAt && !copy.merged) {
    return (
      latest && {
        ...latest,
        owner: input.owner ?? latest.owner,
        savedAt: nextSavedAt(latest.savedAt)
      }
    )
  }
  return rebase(copy.draft, input, latest)
}

/** Only a local edit may recreate a saved source that another window already moved and cleared. */
function resolveTransfer(
  scope: string,
  input: Draft,
  destination: Draft | null,
  sources: ReadonlyMap<string, unknown>,
  retire: ReadonlyMap<string, CopiedPaneDraft>
): Draft | null {
  let confirmed: CopiedPaneDraft | undefined
  let found = false
  for (const [key, copy] of retire) {
    const source = parseStoredNativeChatComposerDraft(sources.get(key))
    const previous = written.get(copy)
    if (!source && previous?.scope === scope && previous.at === destination?.savedAt) {
      return rebase(previous.input, input, destination)
    }
    if (source) {
      found = true
      if (source.savedAt > copy.draft.savedAt) {
        return applyLatest(copy, input, source)
      }
    } else if (copy.durable) {
      confirmed = copy
    }
  }
  return found || !confirmed ? input : applyLatest(confirmed, input, destination)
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
      if (input) {
        result = resolveTransfer(
          scope,
          input,
          parseStoredNativeChatComposerDraft(stored),
          sources,
          retire
        )
        for (const copy of retire.values()) {
          written.set(copy, { scope, input, at: result?.savedAt })
        }
      }
      return result
    },
    retire.keys()
  )
  if (!input || result === input || unconfirmed.get(scope) !== change) {
    return
  }
  const current = records.get(scope)
  if (!current) {
    return
  }
  const next = dirtyScopes.has(scope) ? rebase(input, current, result) : result
  if (next) {
    noteRestoredNativeChatDraft(scope, next)
  }
  reconcileRestoredImageChecks(scope, next?.images ?? [], current.images)
  installNativeChatDraftRecord(scope, next ?? undefined)
  notifyScope(scope)
}
