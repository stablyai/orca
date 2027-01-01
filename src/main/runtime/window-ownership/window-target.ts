import type { RuntimePtyWorktreeRecord } from '../terminal/records/runtime-terminal-state-records'

/** A workspace, or a terminal whose tabs' workspace is its holder's list. */
export type WindowTarget = string | Pick<RuntimePtyWorktreeRecord, 'worktreeId'>
