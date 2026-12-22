import { parsePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import {
  deferredRemovals,
  dirtyScopes,
  records,
  refusedScopes,
  type UnconfirmedDraftChange
} from './native-chat-composer-draft-memory'
import { pruneNativeChatComposerDraftJournal } from './native-chat-composer-draft-journal'
import { nativeChatDraftScopeSupportsStagedRemoteUploads } from './native-chat-draft-scope'

const KEY = 'orca:nativeChatPendingPaneMoves:v1'
type Recovery = { worktreeId: string; ptyId: string; other?: string }
const moves = new Map<string, string>()
let startup: Map<string, Recovery> | undefined

/** Only moves witnessed in this window can redirect unread drafts. */
export function pendingPaneDraftMoves(): ReadonlyMap<string, string> {
  return moves
}

function readRecovery(): Map<string, Recovery> {
  const pending = new Map<string, Recovery>()
  try {
    const raw = localStorage.getItem(KEY)
    const entries: unknown = raw && JSON.parse(raw)
    if (Array.isArray(entries)) {
      for (const entry of entries) {
        if (!Array.isArray(entry)) {
          continue
        }
        const [scope, worktreeId, ptyId, other] = entry
        if (
          typeof scope === 'string' &&
          parsePaneKey(scope) &&
          !nativeChatDraftScopeSupportsStagedRemoteUploads(scope) &&
          typeof worktreeId === 'string' &&
          typeof ptyId === 'string' &&
          ptyId
        ) {
          const validOther =
            typeof other === 'string' &&
            !nativeChatDraftScopeSupportsStagedRemoteUploads(other) &&
            parsePaneKey(other)?.leafId === parsePaneKey(scope)?.leafId
          pending.set(scope, { worktreeId, ptyId, ...(validOther ? { other } : {}) })
        }
      }
    }
  } catch {
    // A window without local storage can still finish its observed moves.
  }
  return pending
}

function writeRecovery(pending: Map<string, Recovery>): void {
  try {
    if (pending.size) {
      const entries = Array.from(pending, ([scope, { worktreeId, ptyId, other }]) => [
        scope,
        worktreeId,
        ptyId,
        other
      ])
      localStorage.setItem(KEY, JSON.stringify(entries))
    } else {
      localStorage.removeItem(KEY)
    }
  } catch {
    // The saved copy stays in IndexedDB until the move commits.
  }
}

/** Storage and the unload journal can hold opposite sides. Only a fresh frame chooses the owner. */
export function preparePaneDraftMove(
  from: string,
  worktreeId: string,
  ptyId: string | null,
  other?: string
): void {
  if (ptyId) {
    const pending = readRecovery()
    startup ??= recoveryCandidates(pending)
    startup.delete(from)
    const previous = pending.get(from)
    if (
      previous?.worktreeId !== worktreeId ||
      previous.ptyId !== ptyId ||
      previous.other !== other
    ) {
      pending.set(from, { worktreeId, ptyId, other })
      writeRecovery(pending)
    }
  }
}

function recoveryCandidates(pending: Map<string, Recovery>): Map<string, Recovery> {
  const candidates = new Map(pending)
  for (const binding of pending.values()) {
    if (binding.other && !candidates.has(binding.other)) {
      candidates.set(binding.other, binding)
    }
  }
  return candidates
}

export function pendingPaneDraftRecoveries(): ReadonlyMap<string, Recovery> {
  return (startup ??= recoveryCandidates(readRecovery()))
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
export function retiringPaneDrafts(scope: string, at: number): string[] | undefined {
  let retire: string[] | undefined
  for (const [source, to] of moves) {
    const removal = deferredRemovals.get(source)
    if (to === scope && removal && at >= removal.savedAt && !records.has(source)) {
      retire ??= []
      retire.push(source)
    }
  }
  return retire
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
      if (!change.retire?.includes(source)) {
        continue
      }
      dirtyScopes.delete(source)
      refusedScopes.delete(source)
      pruneNativeChatComposerDraftJournal(source, change.at)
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
  const pending = readRecovery()
  if (pending.delete(source)) {
    writeRecovery(pending)
  }
}

export function resetPaneDraftMovesForTests(): void {
  startup = undefined
  moves.clear()
}
