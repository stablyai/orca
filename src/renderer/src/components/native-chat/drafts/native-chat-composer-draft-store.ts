import type {
  NativeChatComposerDraft,
  StoredNativeChatComposerDraft,
  NativeChatComposerDraftChange,
  NativeChatComposerDraftOwner,
  NativeChatComposerTargetSelection
} from './native-chat-composer-draft-storage'
import {
  ephemeralDrafts,
  scopeListeners,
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

import {
  captureLaunchDraftDestination,
  currentDraftScope,
  retainLaunchDraftSource
} from './native-chat-launch-draft-source'

import { nativeChatPastedTextToken } from '../paste/native-chat-pasted-text-reference'
import { isNativeChatPickedSkillDraft } from '../../../../../shared/native-chat/input/commands/native-chat-side-chat-command'
import {
  sameDraftOwner,
  sameNativeChatComposerDraftDocument,
  sameNativeChatComposerDraftImages
} from './native-chat-composer-draft-comparison'
import { persistNativeChatComposerDraft } from './native-chat-composer-draft-persistence'
import {
  type DraftAppend,
  hydrateNativeChatComposerDrafts
} from './native-chat-composer-draft-load'

import {
  type NativeChatComposerDraftAddition,
  placeNativeChatComposerDraftAddition,
  withIndependentNativeChatComposerDraft,
  withNativeChatComposerDraftAddition
} from './native-chat-composer-draft-addition'
import { journalNativeChatComposerDraftAddition } from './native-chat-composer-draft-journal'

/** Edit scopes share input machinery but never enter draft persistence. */
export function openNativeChatEditDraft(scopeKey: string, draft: NativeChatComposerDraft): void {
  ephemeralDrafts.set(scopeKey, { scopeKey, active: true })
  updateNativeChatComposerDraft(scopeKey, draft, 'immediate')
}

const EMPTY_DRAFT: DraftRecord = { text: '', images: [], savedAt: 0 }

export function subscribeToNativeChatComposerDraft(
  scopeKey: string,
  listener: () => void
): () => void {
  const destination = captureLaunchDraftDestination(scopeKey)
  scopeKey = currentDraftScope(scopeKey)
  const member = () => listener()
  const listeners = scopeListeners.get(scopeKey) ?? new Set()
  scopeListeners.set(scopeKey, listeners)
  listeners.add(member)
  return () => {
    const current = scopeListeners.get(destination?.scopeKey ?? scopeKey)
    current?.delete(member)
    if (current?.size === 0) {
      scopeListeners.delete(destination?.scopeKey ?? scopeKey)
    }
  }
}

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
      draft,
      resolveNativeChatComposerDraftOwner(scopeKey) ?? draft.owner,
      undefined,
      true
    )
  }
}

function samePastedTextFiles(
  left: Readonly<Record<string, string>> | undefined,
  right: Readonly<Record<string, string>> | undefined
): boolean {
  if (left === right) {
    return true
  }
  const keys = Object.keys(left ?? {})
  return (
    keys.length === Object.keys(right ?? {}).length &&
    keys.every((key) => right && Object.hasOwn(right, key) && left?.[key] === right[key])
  )
}

/** Coalesce typing, persist hand-backs/clears immediately, and remove empty drafts so sent input cannot return. */
export function updateNativeChatComposerDraft(
  reference: string,
  change: NativeChatComposerDraftChange,
  persist: 'immediate' | 'deferred',
  append?: DraftAppend,
  position?: NativeChatDraftPosition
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
  const candidateOrigin = 'skillOrigin' in change ? change.skillOrigin : current.skillOrigin
  const skillOrigin =
    candidateOrigin && isNativeChatPickedSkillDraft(candidateOrigin, text)
      ? candidateOrigin
      : undefined
  const targetSelection =
    'targetSelection' in change ? change.targetSelection : current.targetSelection
  if (
    !position &&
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
  // Stamped once; a chat move re-owns it with reownNativeChatComposerDraft.
  const owner = current.owner ?? change.owner ?? resolveNativeChatComposerDraftOwner(scopeKey)
  const record: DraftRecord = {
    text,
    ...(pastedTextFiles && Object.keys(pastedTextFiles).length ? { pastedTextFiles } : {}),
    ...(document ? { document } : {}),
    ...(skillOrigin ? { skillOrigin } : {}),
    // Why: an unchanged row keeps its identity, so typing does not re-render every image consumer.
    images: sameNativeChatComposerDraftImages(images, current.images)
      ? current.images
      : [...images],
    savedAt: nextSavedAt(),
    ...(owner ? { owner } : {}),
    ...(targetSelection ? { targetSelection } : {}),
    ...(unsavedText === undefined ? {} : { unsavedText })
  }
  installNativeChatDraftRecord(scopeKey, record, position)
  reconcileRestoredImageChecks(scopeKey, record.images)
  notifyScope(scopeKey)
  if (isNativeChatMemoryOnlyDraft(scopeKey)) {
    return
  }
  persistNativeChatComposerDraft(scopeKey, persist, append)
  if (!load.hydrated) {
    // Why: a window whose startup never started the load still gets its saved drafts.
    void hydrateNativeChatComposerDrafts()
  }
}

/** A moved chat's draft is owned by its new workspace, so removing the old one keeps it. */
export function reownNativeChatComposerDraft(
  scopeKey: string,
  owner: NativeChatComposerDraftOwner
): void {
  scopeKey = currentDraftScope(scopeKey)
  if (!load.hydrated) {
    // The saved draft isn't in memory yet: the load applies the new owner when it lands.
    load.reownsBeforeLoad.set(scopeKey, owner)
  }
  const current = records.get(scopeKey)
  if (!current || sameDraftOwner(current.owner, owner)) {
    return
  }
  installNativeChatDraftRecord(scopeKey, { ...current, owner })
  if (!isNativeChatMemoryOnlyDraft(scopeKey)) {
    // Before the load, memory may hold only appended text: change the owner on the saved record
    // in place, so the older saved text is kept. A loaded or edited draft is written whole.
    persistNativeChatComposerDraft(scopeKey, 'immediate', (draft) => {
      const reowned = { ...draft, owner }
      const position = nativeChatDraftPositions.get(draft)
      if (position) {
        nativeChatDraftPositions.set(reowned, position)
      }
      return reowned
    })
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
  const before = records.get(scopeKey)
  const current = readNativeChatComposerDraft(scopeKey)
  const placed = placeNativeChatComposerDraftAddition(current, addition)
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
      ...(owner ? { owner } : {})
    },
    'immediate',
    (loaded) => {
      const merged = compose(loaded)
      if (position) {
        nativeChatDraftPositions.set(merged, position(merged))
      }
      return merged
    },
    position?.({ text, images, document, pastedTextFiles })
  )
  if (text !== current.text) {
    notifyDraftAppend(scopeKey, placed, current)
  }
  const after = records.get(scopeKey)
  if (!after) {
    return true
  }
  // Why: a hand-back the draft already holds changes nothing, but that draft may not be saved yet.
  if (after === before && !hasLocalChange(scopeKey) && !refusedScopes.has(scopeKey)) {
    return true
  }
  return (
    isNativeChatMemoryOnlyDraft(scopeKey) ||
    journalNativeChatComposerDraftAddition(scopeKey, placed, after.savedAt)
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
