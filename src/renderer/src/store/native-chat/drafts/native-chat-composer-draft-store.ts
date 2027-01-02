import { canonicalExecutionHostId } from '#shared/execution-host/execution-host'
import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import type {
  NativeChatComposerDraft,
  StoredNativeChatComposerDraft,
  NativeChatComposerDraftChange,
  NativeChatComposerDraftOwner,
  NativeChatComposerTargetSelection
} from './native-chat-composer-draft-storage'
import {
  ephemeralDrafts,
  isNativeChatSetupDraft,
  refusedScopes,
  records,
  releaseNativeChatComposerSubmission,
  resolveNativeChatComposerDraftOwner,
  isNativeChatEditDraft,
  dirtyScopes,
  installNativeChatDraftRecord,
  reconcileRestoredImageChecks,
  notifyScope,
  isNativeChatMemoryOnlyDraft,
  nextSavedAt,
  load,
  nativeChatDraftPositions,
  notifyDraftAppend,
  hasLocalChange,
  type DraftRecord,
  type DraftSubmission,
  type NativeChatDraftPosition
} from './native-chat-composer-draft-memory'

import { currentDraftScope, retainLaunchDraftSource } from './native-chat-launch-draft-source'

import { nativeChatPastedTextToken } from './native-chat-pasted-text-reference'
import { isNativeChatDocumentPickedSkill } from './native-chat-prompt-skill-offset'
import {
  sameNativeChatComposerDraftDocument,
  sameNativeChatComposerDraftImages,
  samePastedTextFiles
} from './native-chat-composer-draft-comparison'
import {
  flushNativeChatComposerDrafts,
  persistNativeChatComposerDraft,
  type ReturnedDraftPersist
} from './native-chat-composer-draft-persistence'
import {
  type DraftAppend,
  hydrateNativeChatComposerDrafts
} from './native-chat-composer-draft-load'

import {
  additionMetadata,
  type NativeChatComposerDraftAddition,
  placeNativeChatComposerDraftAddition,
  withIndependentNativeChatComposerDraft,
  withNativeChatComposerDraftAddition
} from './native-chat-composer-draft-addition'
import { holdPendingCreationDraft, launchTargets } from './native-chat-launch-draft-checkpoint'
import { ownerForDraftSave } from './native-chat-pane-draft-moves'
import { rememberPaneEdit } from './native-chat-pane-draft-edits'
import { journalNativeChatComposerDraftAddition } from './native-chat-composer-draft-journal'

export { subscribeToNativeChatComposerDraft } from './native-chat-composer-draft-memory'

/** Edit scopes share input machinery but never enter draft persistence. */
export function openNativeChatEditDraft(scopeKey: string, draft: NativeChatComposerDraft): void {
  ephemeralDrafts.set(scopeKey, { scopeKey, active: true })
  updateNativeChatComposerDraft(scopeKey, draft, 'immediate')
}

const EMPTY_DRAFT: DraftRecord = { text: '', images: [], savedAt: 0 }

/** A draft storage refused to save: it is kept in memory only until a later write lands. */
export function isNativeChatComposerDraftUnsaved(scopeKey: string): boolean {
  scopeKey = currentDraftScope(scopeKey)
  return !isNativeChatSetupDraft(scopeKey) && refusedScopes.has(scopeKey) && records.has(scopeKey)
}

export function readNativeChatComposerDraft(
  scopeKey: string
): NativeChatComposerDraft & Pick<StoredNativeChatComposerDraft, 'owner'> {
  return records.get(currentDraftScope(scopeKey)) ?? EMPTY_DRAFT
}

export function readNativeChatComposerTargetSelection(
  scopeKey: string,
  hostId: string | null
): NativeChatComposerTargetSelection | undefined {
  const { targetSelection, owner } = readNativeChatComposerDraft(scopeKey)
  if (!targetSelection) {
    return undefined
  }
  // Older drafts may name the underlying SSH workspace instead of the runtime serving the chat.
  const legacy = owner?.executionHostId
  const pickedOn = targetSelection.pickedOnHost ?? (legacy?.startsWith('ssh:') ? undefined : legacy)
  if (!pickedOn || pickedOn === hostId) {
    return targetSelection
  }
  return (canonicalExecutionHostId(pickedOn) ?? pickedOn) ===
    (canonicalExecutionHostId(hostId) ?? hostId)
    ? targetSelection
    : undefined
}

export function finishNativeChatComposerSubmission(
  scopeKey: string,
  submission: DraftSubmission,
  recover = false
): void {
  scopeKey = submission.scopeKey
  const draft = releaseNativeChatComposerSubmission(scopeKey, submission)
  if (recover && draft) {
    appendToNativeChatComposerDraft(
      scopeKey,
      { ...draft, returnId: `submission-${createNonSecureContextUuid()}` },
      resolveNativeChatComposerDraftOwner(scopeKey) ?? draft.owner,
      undefined,
      true
    )
  }
}

/** Coalesce typing, persist hand-backs/clears immediately, and remove empty drafts so sent input cannot return. */
export function updateNativeChatComposerDraft(
  reference: string,
  change: NativeChatComposerDraftChange,
  persist: 'immediate' | 'deferred',
  append?: DraftAppend,
  position?: NativeChatDraftPosition,
  returned?: ReturnedDraftPersist
): void {
  const scopeKey = currentDraftScope(reference)
  if (isNativeChatEditDraft(scopeKey) && !ephemeralDrafts.has(scopeKey)) {
    return
  }
  const current = records.get(scopeKey) ?? EMPTY_DRAFT
  const text = change.text ?? current.text
  const document = 'document' in change ? change.document : current.document
  const sourcePasted = change.pastedTextFiles ?? current.pastedTextFiles
  const pastedTextFiles = sourcePasted
    ? Object.fromEntries(
        Object.entries(sourcePasted).filter(([id]) => text.includes(nativeChatPastedTextToken(id)))
      )
    : undefined
  const images = change.images ?? current.images
  const unsavedText = change.unsavedText ?? current.unsavedText
  const candidateOrigin =
    'skillOrigin' in change
      ? change.skillOrigin
      : 'document' in change && change.document === undefined && current.document !== undefined
        ? undefined
        : current.skillOrigin
  const skillOrigin =
    candidateOrigin && isNativeChatDocumentPickedSkill(candidateOrigin, text, document)
      ? candidateOrigin
      : undefined
  const targetSelection =
    'targetSelection' in change ? change.targetSelection : current.targetSelection
  if (
    !position &&
    !change.launchReceipt &&
    targetSelection === current.targetSelection &&
    skillOrigin === current.skillOrigin &&
    text === current.text &&
    unsavedText === current.unsavedText &&
    samePastedTextFiles(pastedTextFiles, current.pastedTextFiles) &&
    sameNativeChatComposerDraftDocument(document, current.document) &&
    sameNativeChatComposerDraftImages(images, current.images)
  ) {
    if (persist === 'immediate' && dirtyScopes.has(scopeKey)) {
      persistNativeChatComposerDraft(scopeKey, 'immediate')
    }
    return
  }
  if (text === '' && images.length === 0 && !targetSelection) {
    installNativeChatDraftRecord(scopeKey)
    reconcileRestoredImageChecks(scopeKey, [])
    notifyScope(scopeKey)
    if (!isNativeChatMemoryOnlyDraft(scopeKey)) {
      persistNativeChatComposerDraft(scopeKey, 'immediate', append)
    }
    return
  }
  // A setup's first non-empty input creates its session source; other scopes have none.
  retainLaunchDraftSource(reference)
  const owner = ownerForDraftSave(scopeKey, current.owner ?? change.owner)
  holdPendingCreationDraft(scopeKey)
  const launchMoveTarget = launchTargets.get(scopeKey)
  const launchReceipt = change.launchReceipt ?? current.launchReceipt
  const record: DraftRecord = {
    ...(launchMoveTarget ? { launchMoveTarget } : {}),
    ...(launchReceipt ? { launchReceipt } : {}),
    text,
    ...(pastedTextFiles && Object.keys(pastedTextFiles).length ? { pastedTextFiles } : {}),
    ...(document ? { document } : {}),
    ...(skillOrigin ? { skillOrigin } : {}),
    // Why: an unchanged row keeps its identity, so typing does not re-render every image consumer.
    images: sameNativeChatComposerDraftImages(images, current.images)
      ? current.images
      : [...images],
    savedAt: nextSavedAt(),
    ...(current.paneTransferId ? { paneTransferId: current.paneTransferId } : {}),
    ...(owner ? { owner } : {}),
    ...(targetSelection ? { targetSelection } : {}),
    ...(unsavedText === undefined ? {} : { unsavedText })
  }
  rememberPaneEdit(scopeKey, record, records.get(scopeKey))
  installNativeChatDraftRecord(scopeKey, record, position)
  reconcileRestoredImageChecks(scopeKey, record.images)
  notifyScope(scopeKey)
  if (isNativeChatMemoryOnlyDraft(scopeKey)) {
    return
  }
  persistNativeChatComposerDraft(scopeKey, persist, append, returned)
  if (!load.hydrated) {
    // Why: a window whose startup never started the load still gets its saved drafts.
    void hydrateNativeChatComposerDrafts()
  }
}

/** Replay additions over late hydration without duplicates; true means durable hand-back, allowing deletion of its source copy. */
export function appendToNativeChatComposerDraft(
  scopeKey: string,
  addition: NativeChatComposerDraftAddition,
  owner?: NativeChatComposerDraftOwner,
  position?: (draft: NativeChatComposerDraft) => NativeChatDraftPosition,
  independent = false
): boolean {
  scopeKey = currentDraftScope(scopeKey)
  if (
    addition.returnId &&
    load.hydrated &&
    dirtyScopes.has(scopeKey) &&
    !isNativeChatMemoryOnlyDraft(scopeKey)
  ) {
    flushNativeChatComposerDrafts()
  }
  const before = records.get(scopeKey)
  const current = readNativeChatComposerDraft(scopeKey)
  const placed = placeNativeChatComposerDraftAddition(current, addition)
  const returned: ReturnedDraftPersist | undefined = placed.returnId
    ? {
        before,
        returned: {
          id: placed.returnId,
          addition: {
            ...(placed.text !== undefined ? { text: placed.text } : {}),
            ...(placed.images?.length ? { images: placed.images } : {}),
            ...(placed.document ? { document: placed.document } : {}),
            ...(placed.skillOrigin ? { skillOrigin: placed.skillOrigin } : {}),
            ...(placed.pastedTextFiles ? { pastedTextFiles: placed.pastedTextFiles } : {}),
            ...(placed.fromUser ? { fromUser: true } : {}),
            ...(placed.before ? { before: placed.before } : {}),
            ...(placed.fills?.length ? { fills: placed.fills } : {})
          },
          independent,
          ...(owner ? { owner } : {})
        }
      }
    : undefined
  const add = independent
    ? withIndependentNativeChatComposerDraft
    : withNativeChatComposerDraftAddition
  const compose = (base: StoredNativeChatComposerDraft) => ({ ...base, ...add(base, placed) })
  const { text, images, document, skillOrigin, pastedTextFiles } = compose({
    ...current,
    savedAt: 0
  })
  updateNativeChatComposerDraft(
    scopeKey,
    {
      text,
      images,
      document,
      skillOrigin,
      pastedTextFiles,
      ...additionMetadata(current, placed),
      ...(owner ? { owner } : {})
    },
    'immediate',
    (loaded) => {
      const merged = { ...compose(loaded), ...additionMetadata(loaded, placed) }
      if (position) {
        nativeChatDraftPositions.set(merged, position(merged))
      }
      return merged
    },
    position?.({ text, images, document, pastedTextFiles }),
    returned
  )
  if (text !== current.text) {
    notifyDraftAppend(scopeKey, independent ? { ...placed, independent } : placed, current)
  }
  const after = records.get(scopeKey)
  if (!after) {
    return true
  }
  // Why: a hand-back the draft already holds changes nothing, but that draft may not be saved yet.
  if (after === before && !hasLocalChange(scopeKey) && !refusedScopes.has(scopeKey)) {
    return true
  }
  if (isNativeChatMemoryOnlyDraft(scopeKey)) {
    return true
  }
  return journalNativeChatComposerDraftAddition(
    scopeKey,
    placed,
    after.savedAt,
    independent ? current.text : undefined,
    placed.launchSource ? undefined : after.owner
  )
}

/** Clear only the sent draft’s unchanged portion so late acceptance cannot erase newer typing or attachments. */
export function clearNativeChatComposerDraftIfUnchanged(
  scopeKey: string,
  sent: NativeChatComposerDraft
): boolean {
  const current = readNativeChatComposerDraft(scopeKey)
  if (
    current.text !== sent.text ||
    !sameNativeChatComposerDraftImages(current.images, sent.images)
  ) {
    return false
  }
  updateNativeChatComposerDraft(scopeKey, { text: '', images: [] }, 'immediate')
  return true
}

/** Update the picked command-position skill origin on an existing live draft without creating empty records. */
export function setNativeChatComposerDraftSkillOrigin(
  reference: string,
  skillOrigin: string | undefined
): void {
  const scopeKey = currentDraftScope(reference)
  if (!records.has(scopeKey)) {
    return
  }
  updateNativeChatComposerDraft(scopeKey, { skillOrigin }, 'deferred')
}

/** The agent every later send targets, kept until the next pick. False unless saved drafts loaded:
 *  a write otherwise would replace the saved text and images with the empty in-memory draft. */
export function setNativeChatComposerTargetSelection(
  scopeKey: string,
  targetSelection: NativeChatComposerTargetSelection | undefined
): boolean {
  if (!load.hydrated || load.gaveUp) {
    return false
  }
  // A pick replacing one from under a second ago is coalesced like typing (flushed before quit),
  // so a run of rail picks saves the draft about once; a lone pick still saves now.
  const now = Date.now()
  const replacesRecentPick =
    Boolean(records.get(currentDraftScope(scopeKey))?.targetSelection) &&
    lastPick?.scopeKey === scopeKey &&
    now - lastPick.at < PICK_COALESCE_MS
  // One slot: only the latest pick can be coalesced, and after a clear there is none to replace.
  lastPick = targetSelection ? { scopeKey, at: now } : null
  updateNativeChatComposerDraft(
    scopeKey,
    { targetSelection },
    replacesRecentPick ? 'deferred' : 'immediate'
  )
  return true
}

const PICK_COALESCE_MS = 1000
let lastPick: { scopeKey: string; at: number } | null = null
