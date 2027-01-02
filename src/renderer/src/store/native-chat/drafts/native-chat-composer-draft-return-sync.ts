// Reconcile returned messages with unsaved edits and concurrent saves across windows.

import {
  sameNativeChatComposerDraftContent,
  sameNativeChatComposerDraftDocument,
  sameNativeChatComposerDraftImages,
  sameNativeChatComposerTargetSelection,
  samePastedTextFiles
} from './native-chat-composer-draft-comparison'
import {
  withIndependentNativeChatComposerDraft,
  withNativeChatComposerDraftAddition,
  type NativeChatComposerDraftAddition
} from './native-chat-composer-draft-addition'
import { savedForm } from './native-chat-composer-draft-saved-form'
import {
  hasLocalChange,
  installNativeChatDraftRecord,
  isNativeChatMemoryOnlyDraft,
  isNativeChatSetupDraft,
  nextSavedAt,
  notifyDraftAppend,
  notifyNativeChatComposerDraftInventory,
  notifyScope,
  reconcileRestoredImageChecks,
  records,
  type DraftRecord
} from './native-chat-composer-draft-memory'
import { journalNativeChatComposerDraftAddition } from './native-chat-composer-draft-journal'
import { ownerForDraftSave } from './native-chat-pane-draft-moves'
import { rememberPaneEdit } from './native-chat-pane-draft-edits'
import {
  nativeChatComposerDraftStorage,
  parseStoredNativeChatComposerDraft,
  type NativeChatComposerDraftOwner,
  type StoredNativeChatComposerDraft
} from './native-chat-composer-draft-storage'

type D = StoredNativeChatComposerDraft | null

const MAX_APPLIED_RETURNS = 200

export type ReturnedDraftBroadcast = {
  readonly id: string
  readonly addition: NativeChatComposerDraftAddition
  readonly independent: boolean
  readonly owner?: NativeChatComposerDraftOwner
  readonly savedAt?: number
}

export type ReturnedDraftPersist = {
  readonly before: DraftRecord | undefined
  readonly returned: ReturnedDraftBroadcast
}

const pendingReturns = new Map<string, ReturnedDraftPersist[]>()
const appliedReturns = new Set<string>()
const lastSelfWrites = new Map<string, { draft: D; at: number }>()
const adoptedSavedAt = new Map<string, number>()
const foreignReadSeq = new Map<string, number>()
const localPersistSeq = new Map<string, number>()

/** Each window has its own clock, so two edits can carry the same time. */
export function stillHolds(stored: unknown, moved?: DraftRecord): boolean {
  const [held, was] = [parseStoredNativeChatComposerDraft(stored), moved && savedForm(moved)]
  return (
    !!held &&
    !!was &&
    held.savedAt === was.savedAt &&
    sameNativeChatComposerDraftContent(held, was) &&
    sameNativeChatComposerTargetSelection(held.targetSelection, was.targetSelection)
  )
}

export function queuePendingReturn(scopeKey: string, returned: ReturnedDraftPersist): void {
  const queued = pendingReturns.get(scopeKey) ?? []
  queued.push(returned)
  pendingReturns.set(scopeKey, queued)
}

export function takePendingReturns(scopeKey: string): ReturnedDraftPersist[] | undefined {
  const returns = pendingReturns.get(scopeKey)
  pendingReturns.delete(scopeKey)
  return returns
}

function bumpForeignReadSeq(scopeKey: string): number {
  const next = (foreignReadSeq.get(scopeKey) ?? 0) + 1
  foreignReadSeq.set(scopeKey, next)
  return next
}

function currentForeignReadSeq(scopeKey: string): number | undefined {
  return foreignReadSeq.get(scopeKey)
}

function currentLocalPersistSeq(scopeKey: string): number {
  return localPersistSeq.get(scopeKey) ?? 0
}

export function noteLocalPersist(scopeKey: string): void {
  bumpForeignReadSeq(scopeKey)
  localPersistSeq.set(scopeKey, (localPersistSeq.get(scopeKey) ?? 0) + 1)
}

export function noteSelfWriteConfirmed(scopeKey: string, draft: D, at: number): void {
  lastSelfWrites.set(scopeKey, { draft, at })
  adoptedSavedAt.delete(scopeKey)
}

export function noteAdoptedDraftSavedAt(scopeKey: string, savedAt?: number): void {
  lastSelfWrites.delete(scopeKey)
  if (savedAt !== undefined) {
    adoptedSavedAt.set(scopeKey, savedAt)
  } else {
    adoptedSavedAt.delete(scopeKey)
  }
}

function markReturnApplied(id: string): void {
  appliedReturns.add(id)
  if (appliedReturns.size > MAX_APPLIED_RETURNS) {
    const oldest = appliedReturns.values().next().value
    if (oldest !== undefined) {
      appliedReturns.delete(oldest)
    }
  }
}

function isReturnedDraftBroadcast(value: unknown): value is ReturnedDraftBroadcast {
  return (
    typeof value === 'object' &&
    value !== null &&
    'id' in value &&
    typeof value.id === 'string' &&
    'addition' in value &&
    typeof value.addition === 'object' &&
    value.addition !== null &&
    'independent' in value &&
    typeof value.independent === 'boolean'
  )
}

function matchesSelfWrite(scopeKey: string, stored: D): boolean {
  const self = lastSelfWrites.get(scopeKey)
  return self ? (self.draft ? stillHolds(stored, self.draft) : stored === null) : false
}

function unappliedForeignReturns(
  scopeKey: string,
  returns: readonly ReturnedDraftBroadcast[]
): ReturnedDraftBroadcast[] {
  return returns.filter(
    (item) =>
      !appliedReturns.has(item.id) &&
      (item.savedAt === undefined || adoptedSavedAt.get(scopeKey) !== item.savedAt)
  )
}

export function mergeStoredWithReturns(
  stored: unknown,
  returns: readonly ReturnedDraftPersist[],
  draft: D,
  at: number
): { merged: D; adoptedFromStorage: boolean } {
  const baseBefore = returns[0]?.before
  const base = parseStoredNativeChatComposerDraft(stored)
  if (baseBefore ? stillHolds(base, baseBefore) : base === null) {
    return { merged: draft, adoptedFromStorage: false }
  }
  let next: StoredNativeChatComposerDraft = base ?? { text: '', images: [], savedAt: 0 }
  for (const item of returns) {
    const add = item.returned.independent
      ? withIndependentNativeChatComposerDraft
      : withNativeChatComposerDraftAddition
    next = {
      ...next,
      ...add(next, item.returned.addition),
      owner: next.owner ?? item.returned.owner ?? draft?.owner
    }
  }
  return {
    merged: savedForm({ ...next, savedAt: nextSavedAt(Math.max(next.savedAt, at)) }),
    adoptedFromStorage: true
  }
}

function mergeForeignReturn(scopeKey: string, returned: ReturnedDraftBroadcast): boolean {
  if (isNativeChatSetupDraft(scopeKey) || isNativeChatMemoryOnlyDraft(scopeKey)) {
    return false
  }
  const current = records.get(scopeKey) ?? { text: '', images: [], savedAt: 0 }
  const add = returned.independent
    ? withIndependentNativeChatComposerDraft
    : withNativeChatComposerDraftAddition
  const merged = add(current, returned.addition)
  if (
    merged.text === current.text &&
    samePastedTextFiles(merged.pastedTextFiles, current.pastedTextFiles) &&
    sameNativeChatComposerDraftDocument(merged.document, current.document) &&
    sameNativeChatComposerDraftImages(merged.images, current.images) &&
    merged.skillOrigin === current.skillOrigin
  ) {
    return false
  }
  const owner = ownerForDraftSave(scopeKey, current.owner ?? returned.owner)
  const pasted =
    merged.pastedTextFiles && Object.keys(merged.pastedTextFiles).length
      ? merged.pastedTextFiles
      : undefined
  const record: DraftRecord = {
    ...(current.launchMoveTarget ? { launchMoveTarget: current.launchMoveTarget } : {}),
    ...(current.launchReceipt ? { launchReceipt: current.launchReceipt } : {}),
    text: merged.text,
    ...(pasted ? { pastedTextFiles: pasted } : {}),
    ...(merged.document ? { document: merged.document } : {}),
    ...(merged.skillOrigin ? { skillOrigin: merged.skillOrigin } : {}),
    images: sameNativeChatComposerDraftImages(merged.images, current.images)
      ? current.images
      : [...merged.images],
    savedAt: nextSavedAt(Math.max(current.savedAt, returned.savedAt ?? 0)),
    ...(current.paneTransferId ? { paneTransferId: current.paneTransferId } : {}),
    ...(owner ? { owner } : {}),
    ...(current.targetSelection ? { targetSelection: current.targetSelection } : {}),
    ...(current.unsavedText !== undefined ? { unsavedText: current.unsavedText } : {})
  }
  rememberPaneEdit(scopeKey, record, records.get(scopeKey))
  installNativeChatDraftRecord(scopeKey, record)
  reconcileRestoredImageChecks(scopeKey, record.images, current.images)
  notifyScope(scopeKey)
  notifyNativeChatComposerDraftInventory()
  if (record.text !== current.text) {
    notifyDraftAppend(
      scopeKey,
      returned.independent ? { ...returned.addition, independent: true } : returned.addition,
      current
    )
  }
  journalNativeChatComposerDraftAddition(
    scopeKey,
    returned.addition,
    record.savedAt,
    returned.independent ? current.text : undefined,
    record.owner
  )
  return true
}

function applyForeignReturns(
  scopeKey: string,
  returns: readonly ReturnedDraftBroadcast[],
  persistImmediate: (scopeKey: string) => void
): void {
  let changed = false
  for (const item of unappliedForeignReturns(scopeKey, returns)) {
    markReturnApplied(item.id)
    if (mergeForeignReturn(scopeKey, item)) {
      changed = true
    }
  }
  if (changed) {
    persistImmediate(scopeKey)
  }
}

export function adoptForeignDraft(
  scopeKey: string,
  rawReturns: unknown,
  adoptRecord: (scopeKey: string, draft: DraftRecord | undefined) => void,
  persistImmediate: (scopeKey: string) => void
): void {
  const returns = Array.isArray(rawReturns) ? rawReturns.filter(isReturnedDraftBroadcast) : []
  if (hasLocalChange(scopeKey)) {
    if (returns.length) {
      applyForeignReturns(scopeKey, returns, persistImmediate)
    }
    return
  }
  const seq = bumpForeignReadSeq(scopeKey)
  const persistSeq = currentLocalPersistSeq(scopeKey)
  void nativeChatComposerDraftStorage()
    .read(scopeKey)
    .then((value) => {
      const unapplied = returns.length ? unappliedForeignReturns(scopeKey, returns) : []
      if (hasLocalChange(scopeKey)) {
        if (unapplied.length) {
          applyForeignReturns(scopeKey, unapplied, persistImmediate)
        }
        return
      }
      if (isNativeChatSetupDraft(scopeKey) && value != null) {
        return
      }
      const parsed = parseStoredNativeChatComposerDraft(value)
      if (seq !== currentForeignReadSeq(scopeKey)) {
        if (
          unapplied.length &&
          (persistSeq !== currentLocalPersistSeq(scopeKey) || matchesSelfWrite(scopeKey, parsed))
        ) {
          applyForeignReturns(scopeKey, unapplied, persistImmediate)
        }
        return
      }
      if (unapplied.length && matchesSelfWrite(scopeKey, parsed)) {
        applyForeignReturns(scopeKey, unapplied, persistImmediate)
        return
      }
      returns.forEach((item) => markReturnApplied(item.id))
      adoptRecord(scopeKey, parsed ?? undefined)
    })
    .catch(() => {})
}

export function resetReturnedDraftSyncForTests(): void {
  pendingReturns.clear()
  appliedReturns.clear()
  lastSelfWrites.clear()
  adoptedSavedAt.clear()
  foreignReadSeq.clear()
  localPersistSeq.clear()
}
