import { isTerminalLeafId, makePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { isValidTerminalTabId } from '../../../../shared/workspace-layout/terminal-surfaces/terminal-tab-id'
import type {
  RuntimePtyWorktreeRecord,
  RuntimeLeafRecord
} from '../records/runtime-terminal-state-records'
export type PtyIncarnationHandleRecord = Readonly<{
  handle: string
  incarnationId: string | null
  leafKey: string
}>

export type TerminalHandlePty = {
  record: TerminalHandleRecord
  pty: RuntimePtyWorktreeRecord
}

export type TerminalHandleLeaf = {
  record: TerminalHandleRecord
  leaf: RuntimeLeafRecord
}

export type TerminalHandleRecord = Readonly<{
  handle: string
  runtimeId: string
  rendererGraphEpoch: number
  worktreeId: string
  tabId: string
  leafId: string
  ptyId: string | null
  ptyGeneration: number
  /** Issue-time stamp of the pane main bound a terminal handle for; read only by TerminalPaneRecovery. */
  issuedForPaneKey?: string
}>

export function sameTerminalHandleRecord(
  a: TerminalHandleRecord,
  b: TerminalHandleRecord
): boolean {
  return (
    a.handle === b.handle &&
    a.runtimeId === b.runtimeId &&
    a.rendererGraphEpoch === b.rendererGraphEpoch &&
    a.worktreeId === b.worktreeId &&
    a.tabId === b.tabId &&
    a.leafId === b.leafId &&
    a.ptyId === b.ptyId &&
    a.ptyGeneration === b.ptyGeneration &&
    a.issuedForPaneKey === b.issuedForPaneKey
  )
}

/** Keeps main's recovery pane stamp across graph rebinds while the handle still names the same PTY and pane. */
function preservedIssuedForPaneKey(
  previous: TerminalHandleRecord | undefined,
  leaf: Pick<RuntimeLeafRecord, 'tabId' | 'leafId' | 'ptyId'>
): string | undefined {
  if (!previous?.issuedForPaneKey || previous.ptyId !== leaf.ptyId) {
    return undefined
  }
  const paneKey =
    isValidTerminalTabId(leaf.tabId) && isTerminalLeafId(leaf.leafId)
      ? makePaneKey(leaf.tabId, leaf.leafId)
      : null
  return paneKey === previous.issuedForPaneKey ? previous.issuedForPaneKey : undefined
}

export function buildLeafTerminalHandleRecord(
  handle: string,
  runtimeId: string,
  rendererGraphEpoch: number,
  leaf: Pick<RuntimeLeafRecord, 'worktreeId' | 'tabId' | 'leafId' | 'ptyId' | 'ptyGeneration'>,
  previous?: TerminalHandleRecord
): TerminalHandleRecord {
  const issuedForPaneKey = preservedIssuedForPaneKey(previous, leaf)
  return {
    handle,
    runtimeId,
    rendererGraphEpoch,
    worktreeId: leaf.worktreeId,
    tabId: leaf.tabId,
    leafId: leaf.leafId,
    ptyId: leaf.ptyId,
    ptyGeneration: leaf.ptyGeneration,
    ...(issuedForPaneKey ? { issuedForPaneKey } : {})
  }
}

/** A handle whose terminal main knows, with that terminal's record. */
export type LivePtyHandle = { record: TerminalHandleRecord; pty: RuntimePtyWorktreeRecord }
