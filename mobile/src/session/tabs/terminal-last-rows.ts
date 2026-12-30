import * as z from 'zod'
import type { ExecutionHostId } from '../../../../src/shared/execution-host/execution-host'
import { hostQueryKey } from '../../query/host-query-key'
import type { PersistedHostFamily } from '../../query/host-query-persistence'

// The three terminals a session keeps mounted are the ones a person comes back to.
const KEPT_PER_WORKSPACE = 3

const terminalLastRowsSchema = z.object({
  handle: z.string(),
  savedAt: z.number(),
  cols: z.number().int().positive(),
  rows: z.number().int().positive(),
  data: z.string()
})

/** The rows a terminal showed when it was left, drawn on its next open until the computer sends its screen. */
export type TerminalLastRows = z.infer<typeof terminalLastRowsSchema>

export const terminalLastRowsFamily: PersistedHostFamily<TerminalLastRows[]> = {
  family: 'terminal.lastRows',
  persist: { version: 1, dataSchema: z.array(terminalLastRowsSchema) }
}

export function terminalLastRowsKey(hostId: string, exec: ExecutionHostId, worktreeId: string) {
  return hostQueryKey(hostId, terminalLastRowsFamily.family, { exec, worktree: worktreeId }, {})
}

export function withTerminalLastRows(
  kept: readonly TerminalLastRows[],
  next: TerminalLastRows
): TerminalLastRows[] {
  return [next, ...kept.filter((rows) => rows.handle !== next.handle)].slice(0, KEPT_PER_WORKSPACE)
}
