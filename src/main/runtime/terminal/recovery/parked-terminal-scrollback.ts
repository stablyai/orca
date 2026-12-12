import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import { PROCESS_BOUNDARY_GROUND } from '../../../../shared/terminal/protocol/input-modes/terminal-mode-reset-profiles'
import { makePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type { PtySpawnResult } from '../../../providers/pty/spawn-result'

const ALT_SCREEN_ON = '\x1b[?1049h'
const ALT_SCREEN_OFF = '\x1b[?1049l'
const DEFAULT_SEED_COLS = 80
const DEFAULT_SEED_ROWS = 24

export type ResolvedParkedScrollback = {
  readonly worktreeId: string
  readonly tabId: string
  readonly leafId: string
  readonly paneKey: string
  readonly hostId: WorkspaceSessionPartitionId
  readonly cwd: string
  readonly data: string
  readonly cols: number
  readonly rows: number
  readonly snapshotRef?: string
}

export type PendingParkedScrollbackDelivery = ResolvedParkedScrollback & {
  readonly ptyId: string
  readonly providerSeeded: boolean
  readonly deliveredToSenderIds: Set<number>
}

export function stripUnclosedAltScreen(buffer: string): string {
  const lastOn = buffer.lastIndexOf(ALT_SCREEN_ON)
  const lastOff = buffer.lastIndexOf(ALT_SCREEN_OFF)
  return lastOn > lastOff ? buffer.slice(0, lastOn) : buffer
}

export async function resolveParkedScrollbackForPane(args: {
  readonly session: WorkspaceSessionState | undefined
  readonly worktreeId: string
  readonly tabId: string
  readonly leafId: string
  readonly hostId: WorkspaceSessionPartitionId
  readonly cwd?: string | null
  readonly readSnapshot?: (ref: string) => Promise<string | null>
}): Promise<ResolvedParkedScrollback | null> {
  const { session, worktreeId, tabId, leafId, hostId, cwd, readSnapshot } = args
  if (!session) {
    return null
  }
  const layout = session.terminalLayoutsByTabId?.[tabId]
  const snapshotRef = layout?.scrollbackRefsByLeafId?.[leafId]
  let raw =
    session.localOnlyScrollbackByTabId?.[tabId]?.[leafId] ?? layout?.buffersByLeafId?.[leafId]
  if ((!raw || raw.length === 0) && snapshotRef && readSnapshot) {
    raw = (await readSnapshot(snapshotRef).catch(() => null)) ?? undefined
  }
  if (!raw || raw.length === 0) {
    return null
  }
  const data = stripUnclosedAltScreen(raw)
  if (data.length === 0) {
    return null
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
  return {
    worktreeId,
    tabId,
    leafId,
    paneKey: makePaneKey(tabId, leafId),
    hostId,
    cwd: cwd ?? '',
    data,
    cols,
    rows,
    ...(snapshotRef ? { snapshotRef } : {})
  }
}

export class ParkedScrollbackDeliveryCoordinator {
  private readonly pendingByPtyId = new Map<string, PendingParkedScrollbackDelivery>()

  registerSpawned(ptyId: string, parked: ResolvedParkedScrollback, providerSeeded: boolean): void {
    this.pendingByPtyId.set(ptyId, {
      ...parked,
      ptyId,
      providerSeeded,
      deliveredToSenderIds: new Set()
    })
  }

  prepareForAttach(ptyId: string, terminal: PtySpawnResult, senderId: number): PtySpawnResult {
    const entry = this.pendingByPtyId.get(ptyId)
    if (!entry) {
      return terminal
    }
    if (
      entry.providerSeeded &&
      typeof terminal.snapshot === 'string' &&
      terminal.snapshot.length > 0
    ) {
      entry.deliveredToSenderIds.add(senderId)
      return terminal
    }
    entry.deliveredToSenderIds.add(senderId)
    const {
      snapshot: _snapshot,
      snapshotPrefixAnsi: _prefix,
      snapshotFrameAnsi: _frame,
      snapshotFrameRestoreAnsi: _restore,
      snapshotSeq: _seq,
      snapshotCols: _cols,
      snapshotRows: _rows,
      snapshotKittyKeyboardFlags: _kitty,
      snapshotTerminalOwner: _owner,
      ...rest
    } = terminal
    return {
      ...rest,
      coldRestore: {
        scrollback: `${entry.data}${PROCESS_BOUNDARY_GROUND}`,
        cwd: entry.cwd,
        cols: entry.cols,
        rows: entry.rows
      }
    }
  }

  confirmDelivered(
    paneKey: string,
    ptyId: string,
    senderId: number,
    isBound: (entry: PendingParkedScrollbackDelivery, ptyId: string) => boolean
  ): PendingParkedScrollbackDelivery | null {
    const entry = this.pendingByPtyId.get(ptyId)
    if (
      !entry ||
      entry.paneKey !== paneKey ||
      !entry.deliveredToSenderIds.has(senderId) ||
      !isBound(entry, ptyId)
    ) {
      return null
    }
    this.pendingByPtyId.delete(ptyId)
    return entry
  }

  releaseOnPtyExit(ptyId: string): PendingParkedScrollbackDelivery | null {
    const entry = this.pendingByPtyId.get(ptyId)
    if (!entry) {
      return null
    }
    this.pendingByPtyId.delete(ptyId)
    return entry
  }
}
