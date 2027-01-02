// Persist whole memory records, journal unconfirmed changes on unload, and adopt other windows’ confirmed writes.

import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import {
  STRUCTURED_AGENT_SESSION_DRAFT_SCOPE_PREFIX,
  structuredAgentSessionIdOfDraftScope
} from './native-chat-draft-scope'
import * as launches from './native-chat-launch-draft-checkpoint'
import { savedForm, stillHolds } from './native-chat-composer-draft-saved-form'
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
import {
  isReturnedDraftAddition,
  type ReturnedDraftAddition
} from './native-chat-composer-draft-addition'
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
const isChatMoveReceipt = (id: unknown): id is string =>
  typeof id === 'string' && id.startsWith(CHAT_MOVE_RECEIPT_PREFIX)
type D = StoredNativeChatComposerDraft | null
type R = ChatMoveReconciler
export type ChatMoveReconciler = {
  won: boolean
  set: (d: D) => unknown
  span: (d: StoredNativeChatComposerDraft) => readonly [number, number]
  ownImg: (x: StoredNativeChatComposerDraft['images'][number]) => boolean
  write: (s: D, d: D, more?: readonly R[], must?: boolean, rev?: number) => D | undefined
  live: (d: D, s: D, n?: D, m?: D, more?: readonly R[], rev?: [number, number]) => D | undefined
}
const [settledMoves, pendingMoves] = [new Set<string>(), new Map<string, R>()]
let channel: BroadcastChannel | null = null
const sid = structuredAgentSessionIdOfDraftScope
// When the draft last taken from another window was saved: it holds every message returned by then.
const adoptedAt = new Map<string, number>()
let addReturned: ((scopeKey: string, returned: ReturnedDraftAddition) => void) | null = null
export const setReturnedDraftAdder = (add: typeof addReturned) => void (addReturned = add)
export const broadcastDraft = (
  scopeKey: string,
  settled?: readonly string[] | false,
  returned?: ReturnedDraftAddition
) =>
  settled !== false &&
  channel?.postMessage({ scopeKey, ...(settled?.length ? { settled } : {}), returned })
export const chatMoveDraftReceipt = (from: string, to: string) =>
  sid(from) && sid(to) ? `${CHAT_MOVE_RECEIPT_PREFIX}${sid(from)}:${to}` : undefined
export const isChatDraftMoveSettled = (from: string, to: string): boolean =>
  settledMoves.has(chatMoveDraftReceipt(from, to) ?? '')
export const notePendingChatDraftMove = (from: string, to: string, fn: ChatMoveReconciler) =>
  chatMoveDraftReceipt(from, to) ? pendingMoves.set(chatMoveDraftReceipt(from, to)!, fn) : undefined
const adoptRecord = (scopeKey: string, draft: DraftRecord | undefined): void => (
  draft ? adoptedAt.set(scopeKey, draft.savedAt) : adoptedAt.delete(scopeKey),
  reconcileRestoredImageChecks(scopeKey, draft?.images ?? [], records.get(scopeKey)?.images ?? []),
  installNativeChatDraftRecord(scopeKey, draft),
  notifyScope(scopeKey),
  notifyNativeChatComposerDraftInventory()
)
export async function checkChatDraftMoveSettled(from: string, to: string): Promise<boolean> {
  const id = chatMoveDraftReceipt(from, to)
  if (!id || settledMoves.has(id) || !records.has(from)) {
    return Boolean(id && settledMoves.has(id))
  }
  let stored: D | undefined
  const read = (v: unknown, _: unknown, done: ReadonlySet<string>) =>
    void (done.has(id) && ((stored = parseStoredNativeChatComposerDraft(v)), settledMoves.add(id)))
  const store = nativeChatComposerDraftStorage()
  await store.update(to, read, [], [id]).catch(() => {})
  const ok = stored !== undefined && !hasLocalChange(to) && !isNativeChatSetupDraft(to)
  return (ok && adoptRecord(to, stored ?? undefined), settledMoves.has(id))
}
export function noteLoadedChatDraftMoveReceipts(receipts: Map<string, number>): void {
  const [p, s] = [CHAT_MOVE_RECEIPT_PREFIX, STRUCTURED_AGENT_SESSION_DRAFT_SCOPE_PREFIX]
  for (const id of [...receipts.keys()].filter(isChatMoveReceipt)) {
    const at = id.indexOf(`:${s}`, p.length)
    settledMoves.add(id)
    void (at > p.length && records.has(`${s}${id.slice(p.length, at)}`) && receipts.delete(id))
  }
}

export {
  isKeptLocalPaste,
  stillHolds,
  unavailableNativeChatComposerDraftImage
} from './native-chat-composer-draft-saved-form'

function confirm(
  scopeKey: string,
  change: UnconfirmedDraftChange,
  replayIds?: readonly string[],
  settledReceipts?: readonly string[] | false,
  returned?: ReturnedDraftAddition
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
  broadcastDraft(scopeKey, settledReceipts, returned)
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

function persist(
  scopeKey: string,
  returned?: ReturnedDraftAddition,
  over?: { before?: DraftRecord; append: DraftAppend }
): void {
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
    adds: !!over,
    transfer: retire
      ? { id: createNonSecureContextUuid(), previous: previous?.retire ? previous : undefined }
      : undefined
  }
  unconfirmed.set(scopeKey, change)
  const storage = nativeChatComposerDraftStorage()
  const receipt = draft?.launchReceipt ?? launches.pendingLaunchReceipts.get(scopeKey)
  const movedIn = new Map<string, DraftRecord | undefined>()
  const [moveReceipts, recs]: [string[], Map<string, R>] = [[], new Map()]
  for (const [from, move] of deferredRemovals) {
    if (move.together && move.destinationScope === scopeKey && at >= move.savedAt) {
      movedIn.set(from, movedRevisions.get(from))
      const id = chatMoveDraftReceipt(from, scopeKey)
      const r = id && (moveReceipts.push(id), pendingMoves.get(id))
      void (id && r && recs.set(id, r).get(id)!.set(draft))
    }
  }
  let [settledByOther, wrote, mustCommit] = [false, false, false]
  let [rec, seen, reconcile]: [D, D, R | undefined] = [null, null, undefined]
  let [rest, claimed]: [R[], R[]] = [[], []]
  const sparedSources = new Map<string, D>()
  const removeMoved = (s: unknown, sources: Map<string, unknown>, ids: ReadonlySet<string>) => {
    claimed.forEach((r) => (r.won = false))
    sparedSources.clear()
    const [other, won, claiming]: R[][] = [[], [], []]
    let unsettled = 0
    for (const [from, revision] of movedIn) {
      const id = chatMoveDraftReceipt(from, scopeKey)
      const [done, src] = [Boolean(id && ids.has(id)), sources.get(from)]
      const r = id ? recs.get(id) : undefined
      void (done && !r?.won && sparedSources.set(from, parseStoredNativeChatComposerDraft(src)))
      void (done
        ? r && (r.won ? won : other).push(r)
        : id && ((unsettled += 1), r && !r.won && claiming.push(r)))
      void ((done || !stillHolds(src, revision)) && sources.delete(from))
    }
    ;(claimed = claiming).forEach((r) => (r.won = true))
    if (other.length) {
      ;[reconcile, ...rest] = [...other, ...won]
      ;[seen, mustCommit] = [parseStoredNativeChatComposerDraft(s), unsettled > 0]
      const next = reconcile.write(seen, draft, rest, mustCommit, at)
      ;[settledByOther, wrote, rec] = [true, next !== undefined, next === undefined ? seen : next]
      return next
    }
    const fromId = moved && sid(scopeKey)
    const settled =
      fromId && [...settledMoves].some((r) => r.startsWith(`${CHAT_MOVE_RECEIPT_PREFIX}${fromId}:`))
    return moved && (settled || !stillHolds(s, moved)) ? undefined : draft
  }
  const receipts = [...(receipt ? [receipt] : []), ...moveReceipts]
  let [behindOther, savedAt] = [false, at]
  // Another window can have saved typing this one has not read yet.
  const addToSaved = (stored: unknown) => {
    const held = parseStoredNativeChatComposerDraft(stored)
    behindOther = !!held && !stillHolds(held, over?.before)
    if (!held || !over || !behindOther) {
      return draft
    }
    savedAt = nextSavedAt(held.savedAt)
    return savedForm({ ...over.append(held), savedAt })
  }
  const write =
    change.retire || replay
      ? writeMovedPaneDraft(scopeKey, change, replay)
      : movedIn.size || moved !== undefined || (!draft && receipt)
        ? storage.update(scopeKey, removeMoved, movedIn.keys(), receipts)
        : draft && over && !receipt
          ? storage.update(scopeKey, addToSaved)
          : draft
            ? storage.write(scopeKey, draft, receipt ?? paneEdits.firstPaneDraftWrite(record))
            : storage.remove([scopeKey])
  const written = write.then(
    () => {
      moveReceipts.forEach((id) => settledMoves.add(id) && pendingMoves.delete(id))
      const ids = replay ? [...replay.steps.keys()] : !retire && receipt ? [receipt] : undefined
      if (settledByOther) {
        sparedSources.forEach((spared, from) => {
          const drop = deferredRemovals.get(from)?.destinationScope === scopeKey
          void (drop && deferredRemovals.delete(from), movedRevisions.delete(from))
          void (
            !records.has(from) && (dirtyScopes.delete(from), spared && adoptRecord(from, spared))
          )
        })
        const live = records.get(scopeKey)
        const [m, next] = [live === record ? rec : undefined, wrote ? rec : undefined]
        const rev: [number, number] = [at, live?.savedAt ?? unconfirmed.get(scopeKey)?.at ?? at]
        const adopted = reconcile?.live(live ? savedForm(live) : null, seen, next, m, rest, rev)
        void (adopted !== undefined && adoptRecord(scopeKey, adopted ?? undefined))
      }
      const out = settledByOther && !mustCommit ? (wrote ? undefined : false) : moveReceipts
      confirm(scopeKey, change, ids, out, returned && { ...returned, savedAt })
      if (behindOther) {
        adoptForeignChange({ scopeKey })
      }
      return true
    },
    (error: unknown) => {
      claimed.forEach((r) => (r.won = false))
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

/** Journals a save still on its way; true once the draft outlives a crash. */
export function checkpointNativeChatComposerDraft(scopeKey: string): boolean {
  const change = unconfirmed.get(scopeKey)
  return change
    ? journalNativeChatComposerDraftChanges(new Map([[scopeKey, change]]))
    : records.has(scopeKey) && !hasLocalChange(scopeKey)
}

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
function appendBeforeLoad(
  scopeKey: string,
  append: DraftAppend,
  returned?: ReturnedDraftAddition
): void {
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
        broadcastDraft(scopeKey, undefined, returned)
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
  when: 'immediate' | 'deferred',
  append?: DraftAppend,
  returned?: ReturnedDraftAddition & { before?: DraftRecord }
): void {
  installFlushOnHide()
  if (records.has(scopeKey)) {
    deferredRemovals.delete(scopeKey)
    if (movedRevisions.size) {
      movedRevisions.delete(scopeKey)
    }
  }
  if (pendingMoves.size) {
    const c = records.get(scopeKey)
    pendingMoves.forEach((r, id) => id.endsWith(`:${scopeKey}`) && r.set(c ? savedForm(c) : null))
  }
  if (!load.hydrated && append && !load.editedBeforeLoad.has(scopeKey)) {
    appendBeforeLoad(scopeKey, append, returned)
    return
  }
  if (returned && load.hydrated && !launches.recoveringChats.has(scopeKey)) {
    const { before, ...sent } = returned
    // Typing of this window still on its way is whole; saving that again loses nothing if it is refused.
    const own = dirtyScopes.has(scopeKey) || unconfirmed.get(scopeKey)?.adds === false
    const over = append && !own ? { before, append } : undefined
    dirtyScopes.delete(scopeKey)
    persist(scopeKey, sent, over)
    return
  }
  dirtyScopes.add(scopeKey)
  if (!load.hydrated) {
    load.editedBeforeLoad.add(scopeKey)
  }
  if (when === 'immediate') {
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
  const done =
    payload && 'settled' in payload && Array.isArray(payload.settled) ? payload.settled : []
  done.filter(isChatMoveReceipt).forEach((id) => settledMoves.add(id))
  const scopeKey = payload && 'scopeKey' in payload ? payload.scopeKey : null
  if (typeof scopeKey !== 'string') {
    return
  }
  const returned =
    payload && 'returned' in payload && isReturnedDraftAddition(payload.returned)
      ? payload.returned
      : undefined
  const missing = () => returned && (returned.savedAt ?? Infinity) > (adoptedAt.get(scopeKey) ?? 0)
  if (hasLocalChange(scopeKey)) {
    void (returned && missing() && addReturned?.(scopeKey, returned))
    return
  }
  void nativeChatComposerDraftStorage()
    .read(scopeKey)
    .then((value) => {
      // Typed while reading, or this window's own save landed over the returned message.
      const mine = hasLocalChange(scopeKey) || stillHolds(value, records.get(scopeKey))
      if (returned && mine && missing()) {
        addReturned?.(scopeKey, returned)
      } else if (
        !hasLocalChange(scopeKey) &&
        !(isNativeChatSetupDraft(scopeKey) && value != null)
      ) {
        adoptRecord(scopeKey, parseStoredNativeChatComposerDraft(value) ?? undefined)
      }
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
  ;[settledMoves, pendingMoves].forEach((m) => m.clear())
}
