// Persist whole memory records, journal unconfirmed changes on unload, and adopt other windows’ confirmed writes.

import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import {
  STRUCTURED_AGENT_SESSION_DRAFT_SCOPE_PREFIX,
  structuredAgentSessionIdOfDraftScope
} from './native-chat-draft-scope'
import * as launches from './native-chat-launch-draft-checkpoint'
import {
  sameNativeChatComposerDraftContent,
  sameNativeChatComposerTargetSelection
} from './native-chat-composer-draft-comparison'
import { savedForm } from './native-chat-composer-draft-saved-form'
import {
  dirtyScopes,
  deferredRemovals,
  movedRevisions,
  isNativeChatSetupDraft,
  hasLocalChange,
  load,
  nextSavedAt,
  notifyNativeChatComposerDraftInventory,
  notifyScope,
  records,
  installNativeChatDraftRecord,
  refusedScopes,
  unconfirmed,
  reconcileRestoredImageChecks,
  type DraftRecord,
  type UnconfirmedDraftChange
} from './native-chat-composer-draft-memory'
import type { AppendBeforeLoad, DraftAppend } from './native-chat-composer-draft-load'
import * as paneDrafts from './native-chat-pane-draft-moves'
import { writeMovedPaneDraft } from './native-chat-pane-draft-write'
import * as paneEdits from './native-chat-pane-draft-edits'
import {
  journalNativeChatComposerDraftChanges,
  pruneNativeChatComposerDraftJournal
} from './native-chat-composer-draft-journal'
import {
  nativeChatComposerDraftStorage,
  parseStoredNativeChatComposerDraft,
  type StoredNativeChatComposerDraft
} from './native-chat-composer-draft-storage'

const PERSIST_DEBOUNCE_MS = 250
const CHANNEL_NAME = 'orca-native-chat-composer-drafts'
let flushTimer: ReturnType<typeof setTimeout> | null = null
let flushOnHideInstalled = false
const inFlight = new Set<Promise<boolean>>()
// Per scope, the writes not yet settled: each resolves true once committed, false when refused.
const scopeWrites = new Map<string, Set<Promise<boolean>>>()
const CHAT_MOVE_RECEIPT_PREFIX = 'chat-move-'
const settledChatDraftMoves = new Set<string>()
const isChatMoveReceipt = (id: unknown): id is string =>
  typeof id === 'string' && id.startsWith(CHAT_MOVE_RECEIPT_PREFIX)
type DraftOrNull = StoredNativeChatComposerDraft | null
type ChatMoveReconciler = {
  won: boolean
  set: (d: DraftOrNull) => unknown
  write: (s: DraftOrNull, d: DraftOrNull) => DraftOrNull | undefined
  live: (d: DraftOrNull, matched?: DraftOrNull) => DraftOrNull | undefined
}
const pendingChatDraftMoves = new Map<string, ChatMoveReconciler>()
let channel: BroadcastChannel | null = null
export const broadcastDraft = (scopeKey: string, settled?: readonly string[]) =>
  channel?.postMessage(settled?.length ? { scopeKey, settled } : { scopeKey })
export const chatMoveDraftReceipt = (from: string, to: string) => {
  const [id, p] = [structuredAgentSessionIdOfDraftScope(from), CHAT_MOVE_RECEIPT_PREFIX]
  return id && structuredAgentSessionIdOfDraftScope(to) ? `${p}${id}:${to}` : undefined
}
export const isChatDraftMoveSettled = (from: string, to: string): boolean =>
  settledChatDraftMoves.has(chatMoveDraftReceipt(from, to) ?? '')
export const notePendingChatDraftMove = (from: string, to: string, fn: ChatMoveReconciler) => {
  const id = chatMoveDraftReceipt(from, to)
  if (id) {
    pendingChatDraftMoves.set(id, fn)
  }
}
function adoptRecord(scopeKey: string, draft: DraftRecord | undefined): void {
  reconcileRestoredImageChecks(scopeKey, draft?.images ?? [], records.get(scopeKey)?.images ?? [])
  installNativeChatDraftRecord(scopeKey, draft)
  notifyScope(scopeKey)
  notifyNativeChatComposerDraftInventory()
}
export async function checkChatDraftMoveSettled(from: string, to: string): Promise<boolean> {
  const id = chatMoveDraftReceipt(from, to)
  if (!id || settledChatDraftMoves.has(id) || !records.has(from)) {
    return Boolean(id && settledChatDraftMoves.has(id))
  }
  let stored: DraftOrNull | undefined
  const read = (value: unknown, _: unknown, committed: ReadonlySet<string>) => {
    if (committed.has(id)) {
      settledChatDraftMoves.add(id)
      stored = parseStoredNativeChatComposerDraft(value)
    }
    return undefined
  }
  const storage = nativeChatComposerDraftStorage()
  await storage.update(to, read, [], [id]).catch(() => {})
  if (stored !== undefined && !hasLocalChange(to) && !isNativeChatSetupDraft(to)) {
    adoptRecord(to, stored ?? undefined)
  }
  return settledChatDraftMoves.has(id)
}
export function noteLoadedChatDraftMoveReceipts(receipts: Map<string, number>): void {
  const [p, s] = [CHAT_MOVE_RECEIPT_PREFIX, STRUCTURED_AGENT_SESSION_DRAFT_SCOPE_PREFIX]
  for (const id of receipts.keys()) {
    if (isChatMoveReceipt(id)) {
      settledChatDraftMoves.add(id)
      const at = id.indexOf(`:${s}`, p.length)
      if (at > p.length && records.has(`${s}${id.slice(p.length, at)}`)) {
        receipts.delete(id)
      }
    }
  }
}

export {
  isKeptLocalPaste,
  unavailableNativeChatComposerDraftImage
} from './native-chat-composer-draft-saved-form'

function confirm(
  scopeKey: string,
  change: UnconfirmedDraftChange,
  replayIds?: readonly string[],
  settledReceipts?: readonly string[] | false
): void {
  paneEdits.paneWrites.delete(change)
  if (unconfirmed.get(scopeKey) === change) {
    unconfirmed.delete(scopeKey)
    launches.confirmLaunchDraftWrite(scopeKey, change.draft && change.draft.launchReceipt)
    paneEdits.replayedPaneEdits.delete(scopeKey)
    if (refusedScopes.delete(scopeKey)) {
      notifyScope(scopeKey)
    }
    if (!change.draft && movedRevisions.delete(scopeKey)) {
      // Another window may have written here since; show what it left.
      adoptForeignChange({ scopeKey })
    }
  }
  const ids = change.transfer ? [...(replayIds ?? []), change.transfer.id] : replayIds
  pruneNativeChatComposerDraftJournal(scopeKey, change.at, ids)
  if (settledReceipts !== false) {
    broadcastDraft(scopeKey, settledReceipts)
  }
  if (paneDrafts.confirmDraftRemovals(scopeKey, change, channel)) {
    flushNativeChatComposerDrafts()
  }
}

function markScopeRefused(scopeKey: string, error: unknown): void {
  if (!refusedScopes.has(scopeKey)) {
    console.warn('[native-chat-drafts] a draft could not be saved; it is kept in memory', error)
    refusedScopes.add(scopeKey)
    notifyScope(scopeKey)
  }
}

function refuse(scopeKey: string, change: UnconfirmedDraftChange, error: unknown): void {
  paneEdits.failedPaneWrites.add(change)
  if (unconfirmed.get(scopeKey) !== change) {
    return
  }
  unconfirmed.delete(scopeKey)
  dirtyScopes.add(scopeKey)
  launches.journalRefusal(scopeKey, change, journalNativeChatComposerDraftChanges)
  markScopeRefused(scopeKey, error)
}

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

function persist(scopeKey: string): void {
  // A refused deliberate setup removal retries only null, even beside new live input.
  const record = isNativeChatSetupDraft(scopeKey) ? undefined : records.get(scopeKey)
  const draft = record ? savedForm(record) : null
  const replay = paneEdits.replayedPaneEdits.get(scopeKey)
  const moved = draft ? undefined : movedRevisions.get(scopeKey)
  const at = draft?.savedAt ?? (replay?.cleared ? replay.at : (moved?.savedAt ?? nextSavedAt()))
  const retire = paneDrafts.retiringPaneDrafts(scopeKey, at)
  const previous = retire && unconfirmed.get(scopeKey)
  const change = {
    draft,
    at,
    retire,
    transfer: retire
      ? { id: createNonSecureContextUuid(), previous: previous?.retire ? previous : undefined }
      : undefined
  }
  unconfirmed.set(scopeKey, change)
  const storage = nativeChatComposerDraftStorage()
  const receipt = draft?.launchReceipt ?? launches.pendingLaunchReceipts.get(scopeKey)
  const movedIn = new Map<string, DraftRecord | undefined>()
  const moveReceipts: string[] = []
  let reconcile: ChatMoveReconciler | undefined
  for (const [from, move] of deferredRemovals) {
    if (move.together && move.destinationScope === scopeKey && at >= move.savedAt) {
      movedIn.set(from, movedRevisions.get(from))
      const id = chatMoveDraftReceipt(from, scopeKey)
      if (id) {
        moveReceipts.push(id)
        reconcile ??= pendingChatDraftMoves.get(id)
      }
    }
  }
  reconcile?.set(draft)
  let [settledByOther, wrote, claimed] = [false, false, false]
  let reconciledDraft: DraftOrNull = null
  const sparedSources = new Map<string, DraftOrNull>()
  const removeMoved = (
    stored: unknown,
    sources: Map<string, unknown>,
    committed: ReadonlySet<string>
  ) => {
    let allSettled = moveReceipts.length > 0
    for (const [from, revision] of movedIn) {
      const id = chatMoveDraftReceipt(from, scopeKey)
      const done = Boolean(id && committed.has(id))
      allSettled &&= done
      if (done) {
        sparedSources.set(from, parseStoredNativeChatComposerDraft(sources.get(from)))
      }
      if (done || !stillHolds(sources.get(from), revision)) {
        sources.delete(from)
      }
    }
    if (allSettled && !reconcile?.won) {
      settledByOther = true
      const current = parseStoredNativeChatComposerDraft(stored)
      const next = reconcile?.write(current, draft)
      wrote = next !== undefined
      reconciledDraft = next === undefined ? current : next
      return next
    }
    if (moveReceipts.length && reconcile && !reconcile.won) {
      reconcile.won = claimed = true
    }
    const p = CHAT_MOVE_RECEIPT_PREFIX
    const sid = moved && structuredAgentSessionIdOfDraftScope(scopeKey)
    const settled = sid && [...settledChatDraftMoves].some((r) => r.startsWith(`${p}${sid}:`))
    return moved && (settled || !stillHolds(stored, moved)) ? undefined : draft
  }
  const receipts = [...(receipt ? [receipt] : []), ...moveReceipts]
  const write =
    change.retire || replay
      ? writeMovedPaneDraft(scopeKey, change, replay)
      : movedIn.size || moved !== undefined || (!draft && receipt)
        ? storage.update(scopeKey, removeMoved, movedIn.keys(), receipts)
        : draft
          ? storage.write(scopeKey, draft, receipt ?? paneEdits.firstPaneDraftWrite(record))
          : storage.remove([scopeKey])
  const written = write.then(
    () => {
      for (const id of moveReceipts) {
        settledChatDraftMoves.add(id)
        pendingChatDraftMoves.delete(id)
      }
      const ids = replay ? [...replay.steps.keys()] : !retire && receipt ? [receipt] : undefined
      if (settledByOther) {
        for (const [from, spared] of sparedSources) {
          if (deferredRemovals.get(from)?.destinationScope === scopeKey) {
            deferredRemovals.delete(from)
          }
          movedRevisions.delete(from)
          if (!records.has(from)) {
            dirtyScopes.delete(from)
            if (spared) {
              adoptRecord(from, spared)
            }
          }
        }
        const live = records.get(scopeKey)
        const matched = live?.savedAt === at ? reconciledDraft : undefined
        const adopted = reconcile?.live(live ? savedForm(live) : null, matched)
        if (adopted !== undefined) {
          adoptRecord(scopeKey, adopted ?? undefined)
        }
      }
      confirm(scopeKey, change, ids, settledByOther ? (wrote ? undefined : false) : moveReceipts)
      return true
    },
    (error: unknown) => {
      if (claimed && reconcile) {
        reconcile.won = false
      }
      refuse(scopeKey, change, error)
      return false
    }
  )
  paneEdits.paneWrites.set(change, written)
  track(scopeKey, written)
}

function track(scopeKey: string, written: Promise<boolean>): void {
  inFlight.add(written)
  const pending = scopeWrites.get(scopeKey) ?? new Set()
  scopeWrites.set(scopeKey, pending)
  pending.add(written)
  void written.finally(() => {
    inFlight.delete(written)
    pending.delete(written)
    if (pending.size === 0 && scopeWrites.get(scopeKey) === pending) {
      scopeWrites.delete(scopeKey)
    }
  })
}

export function flushNativeChatComposerDrafts(): void {
  if (flushTimer !== null) {
    clearTimeout(flushTimer)
    flushTimer = null
  }
  for (const scopeKey of dirtyScopes) {
    if (deferredRemovals.has(scopeKey) || launches.recoveringChats.has(scopeKey)) {
      continue
    }
    dirtyScopes.delete(scopeKey)
    persist(scopeKey)
  }
}

/** Storage settles asynchronously; journal unconfirmed and refused writes synchronously before the window leaves. */
export function journalUnconfirmed(): void {
  flushNativeChatComposerDrafts()
  const changes = new Map(unconfirmed)
  for (const scope of dirtyScopes) {
    launches.recoveringChats.get(scope)?.save(changes)
  }
  journalNativeChatComposerDraftChanges(changes)
}

const journalWhenHidden = () => document.visibilityState === 'hidden' && journalUnconfirmed()

function installFlushOnHide(): void {
  if (
    flushOnHideInstalled ||
    typeof window === 'undefined' ||
    typeof window.addEventListener !== 'function' ||
    typeof document === 'undefined'
  ) {
    return
  }
  flushOnHideInstalled = true
  window.addEventListener('pagehide', journalUnconfirmed)
  window.addEventListener('beforeunload', journalUnconfirmed)
  document.addEventListener('visibilitychange', journalWhenHidden)
}

/** Before hydration, append atomically to storage’s current record and replay over the eventual loaded draft. */
function appendBeforeLoad(scopeKey: string, append: DraftAppend): void {
  load.appendSequence += 1
  const { owner, savedAt: appendedAt = 0, launchReceipt } = records.get(scopeKey) ?? {}
  const entry: AppendBeforeLoad = {
    sequence: load.appendSequence,
    append: (draft) => append(owner && !draft.owner ? { ...draft, owner } : draft),
    committed: false
  }
  load.appendsBeforeLoad.set(scopeKey, [...(load.appendsBeforeLoad.get(scopeKey) ?? []), entry])
  const merge = (stored: unknown) => {
    const base = parseStoredNativeChatComposerDraft(stored)
    return savedForm({
      ...entry.append(base ?? { text: '', images: [], savedAt: 0 }),
      savedAt: nextSavedAt()
    })
  }
  const written = nativeChatComposerDraftStorage()
    .update(scopeKey, merge, [], launchReceipt ? [launchReceipt] : [])
    .then(
      () => {
        entry.committed = true
        launches.confirmLaunchDraftWrite(scopeKey, launchReceipt)
        pruneNativeChatComposerDraftJournal(scopeKey, appendedAt)
        broadcastDraft(scopeKey)
        if (paneDrafts.confirmDraftRemovals(scopeKey, { at: appendedAt }, channel)) {
          flushNativeChatComposerDrafts()
        }
        return true
      },
      (error: unknown) => {
        markScopeRefused(scopeKey, error)
        return false
      }
    )
  track(scopeKey, written)
}

/** Coalesce deferred typing; persist immediate edits now, with pre-hydration edits replacing and appends replaying over loaded drafts. */
export function persistNativeChatComposerDraft(
  scopeKey: string,
  persist: 'immediate' | 'deferred',
  append?: DraftAppend
): void {
  installFlushOnHide()
  if (records.has(scopeKey)) {
    deferredRemovals.delete(scopeKey)
    movedRevisions.delete(scopeKey)
  }
  if (!load.hydrated && append && !load.editedBeforeLoad.has(scopeKey)) {
    appendBeforeLoad(scopeKey, append)
    return
  }
  dirtyScopes.add(scopeKey)
  if (!load.hydrated) {
    load.editedBeforeLoad.add(scopeKey)
  }
  if (persist === 'immediate') {
    flushNativeChatComposerDrafts()
    return
  }
  flushTimer ??= setTimeout(flushNativeChatComposerDrafts, PERSIST_DEBOUNCE_MS)
}

/** A deletion also applies to drafts a load still in flight brings back. */
export function deleteLoadingNativeChatComposerDraftsWhere(
  matches: (scopeKey: string, draft: StoredNativeChatComposerDraft) => boolean
): void {
  if (!load.hydrated) {
    load.deletionsBeforeLoad.push(matches)
  }
}

// Adopt another window’s write only while this window has no unsaved local change.
function adoptForeignChange(message: unknown): void {
  const payload = typeof message === 'object' && message !== null ? message : null
  if (payload && 'settled' in payload && Array.isArray(payload.settled)) {
    payload.settled.filter(isChatMoveReceipt).forEach((id) => settledChatDraftMoves.add(id))
  }
  const scopeKey = payload && 'scopeKey' in payload ? payload.scopeKey : null
  if (typeof scopeKey !== 'string' || hasLocalChange(scopeKey)) {
    return
  }
  void nativeChatComposerDraftStorage()
    .read(scopeKey)
    .then((value) => {
      if (hasLocalChange(scopeKey) || (isNativeChatSetupDraft(scopeKey) && value != null)) {
        return
      }
      adoptRecord(scopeKey, parseStoredNativeChatComposerDraft(value) ?? undefined)
    })
    .catch(() => {})
}

export function installNativeChatComposerDraftBroadcast(): void {
  if (channel || typeof BroadcastChannel === 'undefined') {
    return
  }
  channel = new BroadcastChannel(CHANNEL_NAME)
  channel.onmessage = (event) => adoptForeignChange(event.data)
  // Why: Node's channel (unit tests) would otherwise keep the process alive.
  if ('unref' in channel && typeof channel.unref === 'function') {
    channel.unref()
  }
}

/** Flush deferred changes and await every already-issued scope write; true requires commits, false means refusal/failure, and never treat a timeout as success. */
export async function nativeChatComposerDraftWriteSettled(scopeKey: string): Promise<boolean> {
  if (dirtyScopes.has(scopeKey)) {
    flushNativeChatComposerDrafts()
  }
  const pending = scopeWrites.get(scopeKey)
  return pending ? (await Promise.all(pending)).every(Boolean) : true
}

/** Settles once every write issued so far has been confirmed or refused; false if any write was refused. */
export async function nativeChatComposerDraftWritesSettled(): Promise<boolean> {
  let allConfirmed = true
  while (inFlight.size > 0) {
    const results = await Promise.allSettled(inFlight)
    if (results.some((result) => result.status !== 'fulfilled' || !result.value)) {
      allConfirmed = false
    }
  }
  return allConfirmed && refusedScopes.size === 0
}

export function resetNativeChatComposerDraftPersistenceForTests(): void {
  if (flushTimer !== null) {
    clearTimeout(flushTimer)
    flushTimer = null
  }
  channel?.close()
  channel = null
  if (flushOnHideInstalled) {
    flushOnHideInstalled = false
    window.removeEventListener('pagehide', journalUnconfirmed)
    window.removeEventListener('beforeunload', journalUnconfirmed)
    document.removeEventListener('visibilitychange', journalWhenHidden)
  }
  launches.resetLaunchDraftRecoveryForTests()
  inFlight.clear()
  scopeWrites.clear()
  settledChatDraftMoves.clear()
  pendingChatDraftMoves.clear()
}
