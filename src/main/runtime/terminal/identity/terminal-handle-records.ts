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
  /** Issue-time stamp of the pane main bound a terminal handle for; read only by recoverTerminalPane. */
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
