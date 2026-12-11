import type { TerminalIdentitySource } from '../identity/terminal-identity-source'
/** Use graph-sequenced evidence: self-consistency cannot prove attachment, while pending spawns and lost graphs cannot prove detachment (#18191, #7587). */
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import type { PtyPane } from './pty-pane-query'

export type RecordedPtySurface = Pick<
  RuntimePtyWorktreeRecord,
  'ptyId' | 'tabId' | 'paneKey' | 'surfaceRecordedAtGraphSequence'
>

/** Restored claims cannot overrule a witnessed graph drop; default them to no standing (#18191). */
export const SURFACE_CLAIM_WITHOUT_STANDING = 0

/** Allow the one serialized renderer graph already in flight when a spawn names its pane (#7587). */
export function spawnSurfaceClaimSequence(graphSequence: number): number {
  return graphSequence + 1
}

/** Write pane and graph standing together; main-owned layouts store no duplicate claim. */
type SurfaceWrites = Pick<TerminalIdentitySource, 'setRecordedSurface' | 'confirmPtyWorktree'>

export function recordPtySurfaceClaim(
  _source: SurfaceWrites,
  _pty: RecordedPtySurface,
  _paneKey: string | null,
  _graphSequence: number
): void {}

export function recordPtySurface(
  source: SurfaceWrites,
  pty: RecordedPtySurface,
  _tabId: string,
  _paneKey: string,
  _graphSequence: number
): void {
  // A pane is a binding, so worktree stops and sleep act on it even if a cwd guess filed it (#36716).
  source.confirmPtyWorktree(pty)
}

/** Drops a PTY's surface claim; layout-owner builds keep none. */
export function forgetPtySurface(_source: SurfaceWrites, _pty: RecordedPtySurface): void {}

export type PtySurfaceTopology = {
  /** Monotonic count of authoritative graph statements applied so far. */
  graphSequence: number
  /** The ptyId the graph currently binds to this pane, or undefined when it holds no such pane. */
  ptyIdHoldingPane: (tabId: string, leafId: string) => string | null | undefined
}

/** Keep an uncontradicted claim; false reports a live PTY whose surface is gone. */
export function ptyHoldsRecordedSurface(
  ptyId: string,
  recorded: PtyPane,
  topology: PtySurfaceTopology
): boolean {
  const pane = parsePaneKey(recorded.paneKey ?? '')
  if (!recorded.tabId || !pane || pane.tabId !== recorded.tabId) {
    return false
  }
  if (recorded.recordedAtGraphSequence >= topology.graphSequence) {
    return true
  }
  return topology.ptyIdHoldingPane(pane.tabId, pane.leafId) === ptyId
}
