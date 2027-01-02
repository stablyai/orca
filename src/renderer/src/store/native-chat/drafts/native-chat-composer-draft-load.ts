// Preserve pre-hydration edits and replay appends on top of loaded drafts plus the unload journal.

import { restoreSavedNativeChatReplies } from '@/store/native-chat/replies/native-chat-reply-target'
import { draftScopeOfReplyTarget } from './native-chat-draft-scope'
import { noteRestoredNativeChatDraft } from './native-chat-draft-attachment-staging'
import { recoverLoadedLaunchDrafts } from './native-chat-launch-draft-recovery'
import { joinPaneDrafts } from './native-chat-pane-draft-rebase'
import {
  pendingPaneEdit,
  rememberPaneEdit,
  replayedPaneEdits
} from './native-chat-pane-draft-edits'
import { expiredPaneDraftReceipts } from './native-chat-pane-draft-journal'
import {
  deferPaneDraftToFrame,
  forgetPaneDraftMove,
  noteSavedPaneDraft,
  ownerForDraftSave,
  paneDraftsLoaded,
  pendingPaneDraftMoves,
  pendingPaneDraftRecoveries,
  resetPaneDraftMovesForTests
} from './native-chat-pane-draft-moves'
import {
  deferredRemovals,
  dirtyScopes,
  isNativeChatSetupDraft,
  installNativeChatDraftRecord,
  load,
  nextSavedAt,
  nativeChatDraftPositions,
  notifyNativeChatComposerDraftInventory,
  notifyScope,
  records,
  resolveNativeChatComposerDraftOwner,
  reconcileRestoredImageChecks,
  type DraftRecord,
  type NativeChatDraftPosition
} from './native-chat-composer-draft-memory'
import {
  flushNativeChatComposerDrafts,
  installNativeChatComposerDraftBroadcast,
  noteAdoptedDraftSavedAt,
  noteLoadedChatDraftMoveReceipts
} from './native-chat-composer-draft-persistence'
import {
  replayNativeChatComposerDraftJournal,
  snapshotNativeChatComposerDraftJournal,
  type NativeChatComposerDraftJournalSnapshot
} from './native-chat-composer-draft-journal'
import {
  nativeChatComposerDraftStorage,
  parseStoredNativeChatComposerDraft,
  removeLegacyLocalStorageNativeChatComposerDrafts,
  type CopiedPaneDraft,
  type StoredNativeChatComposerDraft
} from './native-chat-composer-draft-storage'

/** Pre-hydration appends replay over loaded drafts; ordinary edits replace them. */
export type DraftAppend = (draft: StoredNativeChatComposerDraft) => StoredNativeChatComposerDraft

/** Atomically append in storage, then replay onto hydration if that load could not have read it. */
export type AppendBeforeLoad = {
  /** In-run order, compared with the order at which a load attempt read storage. */
  readonly sequence: number
  readonly append: DraftAppend
  committed: boolean
}

export type LoadBookkeeping = {
  hydrated: boolean
  /** Every load attempt failed, so memory may lack saved drafts a whole-record write would erase. */
  gaveUp: boolean
  /** Sequence of the last append made before the load landed. */
  appendSequence: number
  readonly editedBeforeLoad: Set<string>
  readonly appendsBeforeLoad: Map<string, AppendBeforeLoad[]>
  readonly deletionsBeforeLoad: ((
    scopeKey: string,
    draft: StoredNativeChatComposerDraft
  ) => boolean)[]
}

// Bound database-open retries; after exhaustion retain memory changes and expose refused saves.
const RETRY_DELAYS_MS = [1_000, 5_000, 30_000]

let hydration: Promise<void> | null = null
let landed = Promise.withResolvers<void>()
let failedLoads = 0
let retryTimer: ReturnType<typeof setTimeout> | null = null

/** The appends this load could not have read: made after it began reading, or never written. */
function withAppends(
  scopeKey: string,
  loaded: StoredNativeChatComposerDraft,
  readAtSequence: number
): DraftLoadResult {
  const missing = (load.appendsBeforeLoad.get(scopeKey) ?? []).filter(
    (entry) => !entry.committed || entry.sequence > readAtSequence
  )
  if (missing.length === 0) {
    return { draft: loaded, changed: false }
  }
  const merged = missing.reduce((draft, entry) => entry.append(draft), loaded)
  return {
    draft: { ...merged, savedAt: nextSavedAt() },
    changed: true,
    position: nativeChatDraftPositions.get(merged)
  }
}

type DraftLoadResult = {
  draft: StoredNativeChatComposerDraft
  changed: boolean
  position?: NativeChatDraftPosition
}

/** A later frame can replace the shell while its draft is still loading. */
function verifyMovedPane(from: string, to: string, draft: StoredNativeChatComposerDraft): boolean {
  const pending = pendingPaneDraftRecoveries()
  const move = pending.get(from)
  const live = resolveNativeChatComposerDraftOwner(to)
  if (
    !move?.ptyId ||
    live?.panePtyId !== move.ptyId ||
    live.workspaceId !== move.worktreeId ||
    (move.executionHostId && move.executionHostId !== live.executionHostId) ||
    (draft.owner &&
      (draft.owner.workspaceId !== live.workspaceId ||
        (draft.owner.panePtyId && draft.owner.panePtyId !== live.panePtyId) ||
        draft.owner.executionHostId !== live.executionHostId))
  ) {
    // Keep the checkpoint. The layout may publish the original binding separately.
    deferPaneDraftToFrame(from)
    return false
  }
  pending.delete(from)
  return true
}

function applyLoaded(
  loaded: ReadonlyMap<string, unknown>,
  readAtSequence: number,
  journal: NativeChatComposerDraftJournalSnapshot,
  receipts: Map<string, number>
): void {
  const drafts = new Map<string, StoredNativeChatComposerDraft | null>()
  for (const [scopeKey, value] of loaded) {
    if (!isNativeChatSetupDraft(scopeKey)) {
      drafts.set(scopeKey, parseStoredNativeChatComposerDraft(value))
    }
  }
  for (const scopeKey of replayNativeChatComposerDraftJournal(drafts, journal, receipts)) {
    const replay = replayedPaneEdits.get(scopeKey)
    if (replay) {
      // Another journal entry may have changed this address during the same replay.
      replay.before = parseStoredNativeChatComposerDraft(loaded.get(scopeKey))
    }
    dirtyScopes.add(scopeKey)
  }
  const moves = pendingPaneDraftMoves()
  for (const [scopeKey, appends] of load.appendsBeforeLoad) {
    // Appended with nothing saved before: an empty draft is what the load would have read.
    if (
      !drafts.has(scopeKey) &&
      appends.some(
        (entry) => !entry.committed || (moves.has(scopeKey) && entry.sequence > readAtSequence)
      )
    ) {
      drafts.set(scopeKey, { text: '', images: [], savedAt: 0 })
    }
  }
  const moved = new Map<string, StoredNativeChatComposerDraft>()
  for (const [scopeKey, stored] of drafts) {
    if (load.editedBeforeLoad.has(scopeKey)) {
      continue
    }
    const destination = moves.get(scopeKey)
    const repliedFrom = draftScopeOfReplyTarget(scopeKey)
    if (
      !stored ||
      (repliedFrom !== null && load.editedBeforeLoad.has(repliedFrom)) ||
      load.deletionsBeforeLoad.some((matches) => matches(destination ?? scopeKey, stored))
    ) {
      // An unreadable record, a journaled removal, one deleted here while loading, or the reply of
      // words that were replaced while loading.
      dirtyScopes.add(scopeKey)
      continue
    }
    const { draft, changed, position } = withAppends(scopeKey, stored, readAtSequence)
    if (changed) {
      rememberPaneEdit(scopeKey, draft, stored)
    }
    if (destination && verifyMovedPane(scopeKey, destination, draft)) {
      if (changed) {
        dirtyScopes.add(scopeKey)
      }
      moved.set(scopeKey, draft)
      continue
    }
    noteSavedPaneDraft(scopeKey, draft.owner, stored.savedAt)
    if (!changed) {
      noteAdoptedDraftSavedAt(scopeKey, stored.savedAt)
    }
    noteRestoredNativeChatDraft(scopeKey, draft)
    reconcileRestoredImageChecks(scopeKey, draft.images, records.get(scopeKey)?.images ?? [])
    installNativeChatDraftRecord(
      scopeKey,
      draft,
      position ?? (changed ? undefined : { at: 'loaded', pending: true })
    )
    if (changed) {
      dirtyScopes.add(scopeKey)
    }
    notifyScope(scopeKey)
  }
  // Restore the destination first so a late read preserves edits and attachments made there.
  for (const [from, to] of moves) {
    const draft = moved.get(from)
    if (!draft) {
      if (!drafts.has(from)) {
        forgetPaneDraftMove(from)
      }
      continue
    }
    installMovedPaneDraft(from, to, draft)
  }
  noteLoadedChatDraftMoveReceipts(receipts)
  finishLoading()
  restoreSavedNativeChatReplies()
  flushNativeChatComposerDrafts()
}

/** Carry the full record, including a selection or an unsaved launch seed with no typed text. */
export function installMovedPaneDraft(
  from: string,
  to: string,
  draft: DraftRecord,
  previous?: CopiedPaneDraft
): void {
  const current = records.get(to)
  const savedAt = nextSavedAt(draft.savedAt)
  const owner = ownerForDraftSave(to, current?.owner ?? draft.owner)
  const merged = { ...joinPaneDrafts(current ?? null, draft), savedAt, owner }
  // Until a move commits, input typed at an intermediate address is still an edit.
  const installed =
    previous && previous.installed.savedAt !== draft.savedAt
      ? { ...joinPaneDrafts(current ?? null, previous.installed), owner }
      : merged
  deferredRemovals.set(from, {
    destinationScope: to,
    savedAt,
    pane: {
      sourceAt: draft.savedAt,
      origin: previous?.origin ?? {
        scope: from,
        sourceAt: draft.savedAt,
        pending: pendingPaneEdit(from, draft)
      },
      installed,
      destination: current,
      pendingDestination: pendingPaneEdit(to, current)
    }
  })
  dirtyScopes.add(from)
  dirtyScopes.add(to)
  noteRestoredNativeChatDraft(to, merged)
  reconcileRestoredImageChecks(to, merged.images, current?.images ?? [])
  installNativeChatDraftRecord(to, merged)
  notifyScope(to)
}

function finishLoading(): void {
  load.hydrated = true
  load.editedBeforeLoad.clear()
  load.appendsBeforeLoad.clear()
  load.deletionsBeforeLoad.length = 0
  paneDraftsLoaded()
  notifyNativeChatComposerDraftInventory()
  landed.resolve()
}

/** False when saved drafts could never be read: then only what was typed since is known. */
export async function nativeChatComposerDraftsLoaded(): Promise<boolean> {
  void hydrateNativeChatComposerDrafts()
  await landed.promise
  return !load.gaveUp
}

function retryLater(error: unknown): void {
  if (failedLoads === 0) {
    console.warn('[native-chat-drafts] saved drafts could not be loaded', error)
  }
  const delay = RETRY_DELAYS_MS[failedLoads]
  failedLoads += 1
  if (delay === undefined) {
    // Given up: what was changed meanwhile is all there is, so nothing waits on a load any more.
    load.gaveUp = true
    finishLoading()
    return
  }
  retryTimer = setTimeout(() => {
    retryTimer = null
    hydration = null
    void hydrateNativeChatComposerDrafts()
  }, delay)
}

/** Loads every saved draft into memory, once; a failed load is retried a few times, then left. */
export function hydrateNativeChatComposerDrafts(): Promise<void> {
  hydration ??= (async () => {
    removeLegacyLocalStorageNativeChatComposerDrafts()
    installNativeChatComposerDraftBroadcast()
    // Why read here: storage applies changes in order, so this load reads every append made so far.
    const readAtSequence = load.appendSequence
    const journal = snapshotNativeChatComposerDraftJournal().filter(
      (entry) => !isNativeChatSetupDraft(entry.scopeKey)
    )
    const storage = nativeChatComposerDraftStorage()
    const receipts = new Map<string, number>()
    const loaded = await storage.loadAll(receipts)
    const launches = load.deletionsBeforeLoad.length ? undefined : journal
    applyLoaded(loaded, readAtSequence, journal, receipts)
    await recoverLoadedLaunchDrafts(launches, receipts)
    if (receipts.size) {
      const stale = expiredPaneDraftReceipts(receipts, journal)
      if (stale.length) {
        void storage.remove([], stale).catch(() => {})
      }
    }
  })().catch(retryLater)
  return hydration
}

/** Startup waits this long at most; a load still running fills its drafts in when it lands. */
export async function waitForNativeChatComposerDrafts(timeoutMs: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  await Promise.race([
    hydrateNativeChatComposerDrafts(),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, timeoutMs)
    })
  ])
  clearTimeout(timer)
}

export function resetNativeChatComposerDraftLoadForTests(): void {
  if (retryTimer !== null) {
    clearTimeout(retryTimer)
    retryTimer = null
  }
  hydration = null
  landed = Promise.withResolvers<void>()
  resetPaneDraftMovesForTests()
  failedLoads = 0
}
