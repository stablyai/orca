import {
  PROCESS_BOUNDARY_GROUND,
  RESET_GRAPHIC_RENDITION
} from '../../../../shared/terminal/protocol/input-modes/terminal-mode-reset-profiles'
import {
  buildFreshShellViewportBlankingSequence,
  buildFreshShellViewportSequence
} from '../../../../shared/terminal/viewport/terminal-fresh-shell-viewport'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type { PtyHistorySeed } from '../../../providers/pty/provider-contract'
import type { PtySpawnResult } from '../../../providers/pty/spawn-result'

const ALT_SCREEN_ON = '\x1b[?1049h'
const ALT_SCREEN_OFF = '\x1b[?1049l'
const DEFAULT_SEED_COLS = 80
const DEFAULT_SEED_ROWS = 24

export type PtyHistorySeedOutcome = {
  readonly seeded: boolean
  readonly hasAuthoritativeHistory: boolean
}

export type ResolvedParkedScrollback = {
  readonly data: string
  readonly cwd: string
  readonly cols: number
  readonly rows: number
}

export type ParkedScrollbackLookupResult =
  | { readonly kind: 'none' }
  | { readonly kind: 'read-failed' }
  | ({ readonly kind: 'ready' } & ResolvedParkedScrollback)

export function stripUnclosedAltScreen(buffer: string): string {
  const lastOn = buffer.lastIndexOf(ALT_SCREEN_ON)
  const lastOff = buffer.lastIndexOf(ALT_SCREEN_OFF)
  return lastOn > lastOff ? buffer.slice(0, lastOn) : buffer
}

/** Synchronous presence check so we can durably hold the leaf before any snapshot file I/O. */
export function hasParkedScrollbackInSession(
  session: WorkspaceSessionState | null | undefined,
  tabId: string,
  leafId: string
): boolean {
  if (!session) {
    return false
  }
  const inlineLocal = session.localOnlyScrollbackByTabId?.[tabId]?.[leafId]
  if (typeof inlineLocal === 'string' && inlineLocal.length > 0) {
    return true
  }
  const layout = session.terminalLayoutsByTabId?.[tabId]
  const inlineBuf = layout?.buffersByLeafId?.[leafId]
  if (typeof inlineBuf === 'string' && inlineBuf.length > 0) {
    return true
  }
  const snapshotRef = layout?.scrollbackRefsByLeafId?.[leafId]
  return typeof snapshotRef === 'string' && snapshotRef.length > 0
}

export async function resolveParkedScrollbackForPane(args: {
  readonly session: WorkspaceSessionState | null | undefined
  readonly tabId: string
  readonly leafId: string
  readonly cwd?: string | null
  readonly readSnapshot?: (ref: string) => Promise<string | null>
}): Promise<ParkedScrollbackLookupResult> {
  const { session, tabId, leafId, cwd, readSnapshot } = args
  if (!session) {
    return { kind: 'none' }
  }
  const layout = session.terminalLayoutsByTabId?.[tabId]
  const snapshotRef = layout?.scrollbackRefsByLeafId?.[leafId]
  let raw =
    session.localOnlyScrollbackByTabId?.[tabId]?.[leafId] ?? layout?.buffersByLeafId?.[leafId]
  if ((!raw || raw.length === 0) && snapshotRef) {
    if (!readSnapshot) {
      return { kind: 'read-failed' }
    }
    try {
      const loaded = await readSnapshot(snapshotRef)
      if (loaded === null) {
        return { kind: 'read-failed' }
      }
      raw = loaded
    } catch {
      return { kind: 'read-failed' }
    }
  }
  if (!raw || raw.length === 0) {
    return { kind: 'none' }
  }
  const data = stripUnclosedAltScreen(raw)
  if (data.length === 0) {
    return { kind: 'none' }
  }
  const savedGrid = layout?.lastGridsByLeafId?.[leafId]
  const cols =
    savedGrid && Number.isFinite(savedGrid.cols) && savedGrid.cols > 0
      ? Math.floor(savedGrid.cols)
      : DEFAULT_SEED_COLS
  const rows =
    savedGrid && Number.isFinite(savedGrid.rows) && savedGrid.rows > 0
      ? Math.floor(savedGrid.rows)
      : DEFAULT_SEED_ROWS
  return { kind: 'ready', data, cwd: cwd ?? '', cols, rows }
}

/** Format parked scrollback for pre-seeding main's in-process headless model before live output. */
export function formatParkedHeadlessSeed(seed: Pick<PtyHistorySeed, 'data' | 'rows'>): string {
  const position = buildFreshShellViewportSequence(seed.rows, process.platform === 'win32')
  return `${seed.data}${PROCESS_BOUNDARY_GROUND}${position}`
}

/** Narrow fallback for degraded in-process providers or declined fresh seeds; never wipes live output or seq. */
export function applyParkedScrollbackFallbackToAttach(
  terminal: PtySpawnResult,
  parked: ResolvedParkedScrollback | null,
  headlessSnapshot: { data: string; cols: number; rows: number; seq?: number } | null
): PtySpawnResult {
  if (terminal.coldRestore) {
    return terminal
  }
  if (typeof terminal.snapshot === 'string' && terminal.snapshot.length > 0) {
    if (!parked) {
      return terminal
    }
    const rows = terminal.snapshotRows ?? parked.rows
    const prefix = `${parked.data}${PROCESS_BOUNDARY_GROUND}${buildFreshShellViewportBlankingSequence(rows)}${RESET_GRAPHIC_RENDITION}`
    // Drop split-frame hints so the renderer paints the full ordered history + live suffix in one pass.
    const {
      snapshotPrefixAnsi: _prefix,
      snapshotFrameAnsi: _frame,
      snapshotFrameRestoreAnsi: _restore,
      ...rest
    } = terminal
    return { ...rest, snapshot: `${prefix}${terminal.snapshot}` }
  }
  if (typeof terminal.replay === 'string' && terminal.replay.length > 0) {
    if (!parked) {
      return terminal
    }
    const prefix = `${parked.data}${PROCESS_BOUNDARY_GROUND}${buildFreshShellViewportBlankingSequence(parked.rows)}${RESET_GRAPHIC_RENDITION}`
    return { ...terminal, replay: `${prefix}${terminal.replay}` }
  }
  if (headlessSnapshot && headlessSnapshot.data.length > 0) {
    return {
      ...terminal,
      snapshot: headlessSnapshot.data,
      snapshotCols: headlessSnapshot.cols,
      snapshotRows: headlessSnapshot.rows,
      ...(typeof headlessSnapshot.seq === 'number' ? { snapshotSeq: headlessSnapshot.seq } : {})
    }
  }
  if (!parked) {
    return terminal
  }
  return {
    ...terminal,
    coldRestore: {
      scrollback: `${parked.data}${PROCESS_BOUNDARY_GROUND}`,
      cwd: parked.cwd,
      cols: parked.cols,
      rows: parked.rows
    }
  }
}
