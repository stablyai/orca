import { ReverseIndexedMap } from '../../../../../shared/collections/reverse-indexed-map'
import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import {
  deferredRemovals,
  dirtyScopes,
  load,
  resolveNativeChatComposerDraftOwner,
  records,
  refusedScopes,
  unconfirmed,
  type UnconfirmedDraftChange
} from './native-chat-composer-draft-memory'
import { tryWriteRaw, writePaneMarkers } from './native-chat-pane-draft-quota'
import { pruneNativeChatComposerDraftJournal } from './native-chat-composer-draft-journal'
import { replayedPaneEdits } from './native-chat-pane-draft-edits'
import type {
  CopiedPaneDraft,
  NativeChatComposerDraftOwner
} from './native-chat-composer-draft-storage'
import { parseDraftPane } from './native-chat-draft-scope'

const PREFIX = 'orca:nativeChatPendingPaneMoves:v1:'
type Recovery = {
  worktreeId: string
  ptyId?: string
  executionHostId?: string
  sourceAt?: number
  awaitingBinding?: true
}
type Recoveries = ReverseIndexedMap<string, Recovery, string>
const moves = new Map<string, string>()
const checkpoints = new Map<string, string[]>()
export const previousPaneDrafts = new Map<string, Partial<Recovery>>()
let startup: Recoveries | undefined
const onLoaded = new Set<() => void>()

export function onPaneDraftsLoaded(listener: () => void): () => void {
  if (!load.hydrated) {
    onLoaded.add(listener)
  }
  return () => onLoaded.delete(listener)
}

export function paneDraftsLoaded(): void {
  for (const listener of onLoaded) {
    listener()
  }
  onLoaded.clear()
}

/** A restart may replace the process without changing the tab, host or workspace. */
export function ownerForDraftSave(
  scope: string,
  owner?: NativeChatComposerDraftOwner
): NativeChatComposerDraftOwner | undefined {
  if (!owner || !isPaneScope(scope)) {
    return owner ?? resolveNativeChatComposerDraftOwner(scope)
  }
  const live = resolveNativeChatComposerDraftOwner(scope)
  return live?.panePtyId &&
    live.workspaceId === owner.workspaceId &&
    live.executionHostId === owner.executionHostId
    ? live
    : owner
}

/** A different client may have moved the pane while this window was closed. */
export function noteSavedPaneDraft(
  scope: string,
  owner: NativeChatComposerDraftOwner | undefined,
  savedAt: number
): void {
  if (!isPaneScope(scope)) {
    return
  }
  const candidates = pendingPaneDraftRecoveries()
  const checkpoint = candidates.get(scope)
  if (!owner) {
    if (!checkpoint) {
      previousPaneDrafts.set(scope, { sourceAt: savedAt })
    }
    return
  }
  // Another process can save to the old address after an interrupted move.
  const matches =
    checkpoint?.worktreeId === owner.workspaceId &&
    (!checkpoint.executionHostId || checkpoint.executionHostId === owner.executionHostId) &&
    (!owner.panePtyId ||
      checkpoint.ptyId === owner.panePtyId ||
      savedAt <= (checkpoint.sourceAt ?? -Infinity))
  candidates.set(scope, {
    worktreeId: owner.workspaceId,
    awaitingBinding: matches ? checkpoint.awaitingBinding : undefined,
    ptyId: matches ? (checkpoint.ptyId ?? owner.panePtyId) : owner.panePtyId,
    executionHostId: owner.executionHostId
  })
}

/** Only moves witnessed in this window can redirect unread drafts. */
export function pendingPaneDraftMoves(): ReadonlyMap<string, string> {
  return moves
}

export function deferPaneDraftToFrame(from: string): void {
  moves.delete(from)
}

function rememberCheckpoint(scope: string, key: string): void {
  const keys = checkpoints.get(scope) ?? []
  keys.push(key)
  checkpoints.set(scope, keys)
}

function removeCheckpoint(key: string, restore?: () => void): void {
  try {
    localStorage.removeItem(key)
    restore?.()
  } catch {
    // Interrupted moves are rechecked against the live pane on next launch.
  }
}

function isPaneScope(scope: unknown): scope is string {
  return typeof scope === 'string' && !!parseDraftPane(scope)
}

function readRecovery(): Recoveries {
  const candidates = new ReverseIndexedMap<string, Recovery, string>((value) => [value.worktreeId])
  try {
    for (let index = 0; index < localStorage.length; index++) {
      const key = localStorage.key(index)
      if (!key?.startsWith(PREFIX)) {
        continue
      }
      const raw = localStorage.getItem(key)
      let entry: unknown
      try {
        entry = raw && JSON.parse(raw)
      } catch {
        continue
      }
      if (!Array.isArray(entry)) {
        continue
      }
      const [scope, worktreeId, ptyId, other, at, host] = entry
      if (
        !isPaneScope(scope) ||
        typeof worktreeId !== 'string' ||
        typeof ptyId !== 'string' ||
        !ptyId
      ) {
        continue
      }
      rememberCheckpoint(scope, key)
      const waiting = typeof other?.awaitingHost === 'string'
      const sourceAt = typeof at === 'number' ? at : undefined
      const candidate: Recovery = {
        worktreeId,
        ptyId,
        sourceAt,
        executionHostId: typeof host === 'string' ? host : undefined,
        ...(waiting ? { executionHostId: other.awaitingHost, awaitingBinding: true } : {})
      }
      if ((candidates.get(scope)?.sourceAt ?? 0) <= (sourceAt ?? 0)) {
        candidates.set(scope, candidate)
      }
      if (
        isPaneScope(other) &&
        !candidates.has(other) &&
        parseDraftPane(other)?.leafId === parseDraftPane(scope)?.leafId
      ) {
        candidates.set(other, candidate)
      }
    }
  } catch {
    // A window without local storage can still finish its observed moves.
  }
  return candidates
}

export function pendingPaneDraftRecoveries(): Recoveries {
  return (startup ??= readRecovery())
}

/** Keep the process check across restarts even when the draft predates owner metadata. */
export function reservePreviousPaneDraft(from: string): boolean {
  const candidate = startup?.get(from)
  const draft = records.get(from)
  if (!candidate || !draft) {
    return false
  }
  previousPaneDrafts.set(from, { ...candidate, sourceAt: draft.savedAt })
  startup?.delete(from)
  return true
}

type Marker = { from: string; write: () => boolean }
let frame: Marker[] | undefined

/** Share a single quota fallback across all the moves in a frame. */
export function withPaneDraftMarkers<T extends unknown[]>(apply: (...args: T) => void) {
  return (...args: T): void => {
    if (frame) {
      return apply(...args)
    }
    frame = []
    try {
      apply(...args)
    } finally {
      const pending = frame
      frame = undefined
      if (pending.length) {
        writePaneMarkers(pending.map(({ write }) => write))
      }
    }
  }
}

/** Give each attempt its own key. A refusal in another window must never clear this one. */
export function preparePaneDraftMove(
  from: string,
  worktreeId: string,
  ptyId: string | null,
  other?: string | { awaitingHost: string },
  host?: string
): ((outcome?: 'unconfirmed') => void) | undefined {
  if (!ptyId) {
    return
  }
  const candidates = pendingPaneDraftRecoveries()
  const key = PREFIX + createNonSecureContextUuid()
  try {
    const draft = records.get(from)
    const owner = draft?.owner ?? resolveNativeChatComposerDraftOwner(from)
    const sourceHost = owner?.executionHostId ?? host
    const sourceAt = draft?.savedAt ?? Date.now()
    const value = JSON.stringify([from, worktreeId, ptyId, other, sourceAt, sourceHost])
    const write = () => {
      if (!tryWriteRaw(key, value)) {
        return false
      }
      if (other) {
        rememberCheckpoint(from, key)
      }
      return true
    }
    if (other && frame) {
      if (!write()) {
        frame.push({ from, write })
      }
    } else {
      const saved = writePaneMarkers([write])
      if (saved && !other) {
        const restore = typeof saved === 'function' ? saved : undefined
        return (outcome) =>
          outcome === 'unconfirmed' ? rememberCheckpoint(from, key) : removeCheckpoint(key, restore)
      }
    }
  } catch {
    // The saved copy stays in IndexedDB until the move commits.
  }
  candidates.delete(from)
  return undefined
}

export function rememberPaneDraftMove(from: string, to: string): CopiedPaneDraft | undefined {
  if (moves.has(from)) {
    return
  }
  let previous: CopiedPaneDraft | undefined
  for (const [source, destination] of moves) {
    if (destination === from) {
      moves.set(source, to)
      const removal = deferredRemovals.get(source)
      if (removal) {
        previous = removal.pane
        removal.destinationScope = to
      }
    }
  }
  if (moves.has(to)) {
    forgetPaneDraftMove(to)
    deferredRemovals.delete(to)
  }
  moves.set(from, to)
  return previous
}

/** Only retire a source after its contents have been folded into this exact write. */
export function retiringPaneDrafts(scope: string, at: number): UnconfirmedDraftChange['retire'] {
  let retire: Map<string, CopiedPaneDraft> | undefined
  for (const [source, to] of moves) {
    const removal = deferredRemovals.get(source)
    if (to === scope && removal?.pane && at >= removal.savedAt && !records.has(source)) {
      retire ??= new Map()
      retire.set(source, removal.pane)
    }
  }
  return retire
}

/** The write that saved a draft in its new place already removed it here. */
function settleRemoved(
  source: string,
  at: number,
  channel: BroadcastChannel | null,
  replayIds?: readonly string[]
): void {
  dirtyScopes.delete(source)
  refusedScopes.delete(source)
  pruneNativeChatComposerDraftJournal(source, at, replayIds)
  channel?.postMessage({ scopeKey: source })
}

export function confirmDraftRemovals(
  scope: string,
  change: { at: number } & Partial<UnconfirmedDraftChange>,
  channel: BroadcastChannel | null
): boolean {
  if (
    change.draft === null &&
    (moves.has(scope) || previousPaneDrafts.has(scope)) &&
    !deferredRemovals.has(scope)
  ) {
    forgetPaneDraftMove(scope)
  }
  let released = false
  for (const [source, pending] of deferredRemovals) {
    if (pending.destinationScope !== scope || change.at < pending.savedAt) {
      continue
    }
    if (moves.has(source)) {
      const retired = change.retire?.get(source)
      // Later input may still need to rebase against the move's committed revision.
      if (
        !retired ||
        retired !== pending.pane ||
        unconfirmed.get(scope)?.retire?.get(source) === retired
      ) {
        continue
      }
      const replay = replayedPaneEdits.get(source)
      const ids = replay && [...replay.steps.keys()]
      replayedPaneEdits.delete(source)
      settleRemoved(source, retired.sourceAt, channel, ids)
      forgetPaneDraftMove(source)
    } else if (pending.removing) {
      // Another write carries the removal; what stands there after it was typed later.
      if (pending.removing !== change) {
        continue
      }
      settleRemoved(source, pending.savedAt, channel)
    } else {
      released = true
    }
    deferredRemovals.delete(source)
  }
  return released
}

export function forgetPaneDraftMove(source: string): void {
  if (frame?.length) {
    frame = frame.filter(({ from }) => from !== source)
  }
  moves.delete(source)
  previousPaneDrafts.delete(source)
  startup?.delete(source)
  for (const key of checkpoints.get(source) ?? []) {
    removeCheckpoint(key)
  }
  checkpoints.delete(source)
}

export function resetPaneDraftMovesForTests(): void {
  previousPaneDrafts.clear()
  replayedPaneEdits.clear()
  onLoaded.clear()
  startup = undefined
  checkpoints.clear()
  moves.clear()
}
