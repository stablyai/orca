import { ReverseIndexedMap } from '../../../../../shared/collections/reverse-indexed-map'
import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import { parsePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import {
  deferredRemovals,
  dirtyScopes,
  installNativeChatDraftRecord,
  load,
  nextSavedAt,
  notifyScope,
  reconcileRestoredImageChecks,
  resolveNativeChatComposerDraftOwner,
  unconfirmed,
  records,
  refusedScopes,
  type UnconfirmedDraftChange
} from './native-chat-composer-draft-memory'
import { pruneNativeChatComposerDraftJournal } from './native-chat-composer-draft-journal'
import {
  nativeChatComposerDraftStorage,
  parseStoredNativeChatComposerDraft,
  type NativeChatComposerDraftOwner
} from './native-chat-composer-draft-storage'
import { withNativeChatComposerDraftAddition } from './native-chat-composer-draft-addition'
import { noteRestoredNativeChatDraft } from './native-chat-draft-attachment-staging'
import { nativeChatDraftScopeSupportsStagedRemoteUploads } from './native-chat-draft-scope'

const PREFIX = 'orca:nativeChatPendingPaneMoves:v1:'
type Recovery = { worktreeId: string; ptyId: string; executionHostId?: string }
type Recoveries = ReverseIndexedMap<string, Recovery, string>
const moves = new Map<string, string>()
const checkpoints = new Map<string, string[]>()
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

/** Stamp older drafts on the next edit or move, only when the original route still agrees. */
export function ownerForDraftSave(
  scope: string,
  owner?: NativeChatComposerDraftOwner
): NativeChatComposerDraftOwner | undefined {
  if (!owner || owner.panePtyId || !isPaneScope(scope)) {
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
export function noteSavedPaneDraft(scope: string, owner?: NativeChatComposerDraftOwner): void {
  if (!owner?.panePtyId || !isPaneScope(scope)) {
    return
  }
  pendingPaneDraftRecoveries().set(scope, {
    worktreeId: owner.workspaceId,
    ptyId: owner.panePtyId,
    executionHostId: owner.executionHostId
  })
}

/** Only moves witnessed in this window can redirect unread drafts. */
export function pendingPaneDraftMoves(): ReadonlyMap<string, string> {
  return moves
}

function rememberCheckpoint(scope: string, key: string): void {
  const keys = checkpoints.get(scope) ?? []
  keys.push(key)
  checkpoints.set(scope, keys)
}

function removeCheckpoint(key: string): void {
  try {
    localStorage.removeItem(key)
  } catch {
    // Interrupted moves are rechecked against the live pane on next launch.
  }
}

function isPaneScope(scope: unknown): scope is string {
  return (
    typeof scope === 'string' &&
    !!parsePaneKey(scope) &&
    !nativeChatDraftScopeSupportsStagedRemoteUploads(scope)
  )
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
      const [scope, worktreeId, ptyId, other] = entry
      if (
        !isPaneScope(scope) ||
        typeof worktreeId !== 'string' ||
        typeof ptyId !== 'string' ||
        !ptyId
      ) {
        continue
      }
      rememberCheckpoint(scope, key)
      candidates.set(scope, { worktreeId, ptyId })
      if (
        isPaneScope(other) &&
        !candidates.has(other) &&
        parsePaneKey(other)?.leafId === parsePaneKey(scope)?.leafId
      ) {
        candidates.set(other, { worktreeId, ptyId })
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

/** Give each attempt its own key. A refusal in another window must never clear this one. */
export function preparePaneDraftMove(
  from: string,
  worktreeId: string,
  ptyId: string | null,
  other?: string
): (() => void) | undefined {
  if (!ptyId) {
    return
  }
  const candidates = pendingPaneDraftRecoveries()
  const key = PREFIX + createNonSecureContextUuid()
  try {
    localStorage.setItem(key, JSON.stringify([from, worktreeId, ptyId, other]))
    if (!other) {
      return () => removeCheckpoint(key)
    }
    rememberCheckpoint(from, key)
  } catch {
    // The saved copy stays in IndexedDB until the move commits.
  }
  candidates.delete(from)
  return undefined
}

export function rememberPaneDraftMove(from: string, to: string): void {
  if (moves.has(from)) {
    return
  }
  if (moves.has(to)) {
    forgetPaneDraftMove(to)
    deferredRemovals.delete(to)
  }
  for (const [source, destination] of moves) {
    if (destination === from) {
      moves.set(source, to)
      const removal = deferredRemovals.get(source)
      if (removal) {
        removal.destinationScope = to
      }
    }
  }
  moves.set(from, to)
}

/** Only retire a source after its contents have been folded into this exact write. */
export function retiringPaneDrafts(scope: string, at: number): UnconfirmedDraftChange['retire'] {
  let retire: Map<string, { savedAt: number; unchanged: boolean }> | undefined
  for (const [source, to] of moves) {
    const removal = deferredRemovals.get(source)
    if (
      to === scope &&
      removal?.copiedAt !== undefined &&
      at >= removal.savedAt &&
      !records.has(source)
    ) {
      retire ??= new Map()
      retire.set(source, {
        savedAt: removal.copiedAt,
        unchanged: !removal.merged && at === removal.savedAt
      })
    }
  }
  return retire
}

/** A different window may have edited the source, or completed the same move, since pickup. */
export async function writeMovedPaneDraft(
  scope: string,
  change: UnconfirmedDraftChange,
  retire: NonNullable<UnconfirmedDraftChange['retire']>
): Promise<void> {
  let result = change.draft
  await nativeChatComposerDraftStorage().update(
    scope,
    (stored, sources) => {
      for (const [key, { savedAt, unchanged }] of retire) {
        const source = parseStoredNativeChatComposerDraft(sources.get(key))
        const latest = source ?? (unchanged ? parseStoredNativeChatComposerDraft(stored) : null)
        if (!latest || latest.savedAt <= savedAt) {
          continue
        }
        if (!result || (unchanged && result === change.draft && retire.size === 1)) {
          result = latest
        } else {
          const held = new Set(result.images.map(({ id }) => id))
          const newer = { ...latest, images: latest.images.filter(({ id }) => !held.has(id)) }
          result = { ...latest, ...result, ...withNativeChatComposerDraftAddition(result, newer) }
        }
        result = { ...result, savedAt: nextSavedAt(latest.savedAt) }
      }
      return result
    },
    retire.keys()
  )
  if (
    !result ||
    result === change.draft ||
    unconfirmed.get(scope) !== change ||
    dirtyScopes.has(scope)
  ) {
    return
  }
  noteRestoredNativeChatDraft(scope, result)
  reconcileRestoredImageChecks(scope, result.images, records.get(scope)?.images ?? [])
  installNativeChatDraftRecord(scope, result)
  notifyScope(scope)
}

export function confirmDraftRemovals(
  scope: string,
  change: { at: number } & Partial<UnconfirmedDraftChange>,
  channel: BroadcastChannel | null
): boolean {
  if (change.draft === null && moves.has(scope) && !deferredRemovals.has(scope)) {
    forgetPaneDraftMove(scope)
  }
  let released = false
  for (const [source, pending] of deferredRemovals) {
    if (pending.destinationScope !== scope || change.at < pending.savedAt) {
      continue
    }
    if (moves.has(source)) {
      const retired = change.retire?.get(source)
      if (!retired || retired.savedAt !== pending.copiedAt) {
        continue
      }
      dirtyScopes.delete(source)
      refusedScopes.delete(source)
      pruneNativeChatComposerDraftJournal(source, retired.savedAt)
      forgetPaneDraftMove(source)
      channel?.postMessage({ scopeKey: source })
    } else {
      released = true
    }
    deferredRemovals.delete(source)
  }
  return released
}

export function forgetPaneDraftMove(source: string): void {
  moves.delete(source)
  startup?.delete(source)
  for (const key of checkpoints.get(source) ?? []) {
    removeCheckpoint(key)
  }
  checkpoints.delete(source)
}

export function resetPaneDraftMovesForTests(): void {
  onLoaded.clear()
  startup = undefined
  checkpoints.clear()
  moves.clear()
}
