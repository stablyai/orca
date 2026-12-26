import type { RuntimeWorktreePsSummary } from '../../../../shared/worktree/catalog/runtime-worktree-contracts'
import type { TerminalInput } from '../../terminal/input/terminal-input-contract'
import type { TerminalRecords } from '../../terminal/records/terminal-records-contract'
import type { RuntimeWorktreeAgentSource } from './runtime-worktree-agent-source'

/** Gives each terminal-backed row on the page the same agentWait `terminal show` reports for its handle. */
export async function attachRuntimeWorktreeAgentRowWaits<
  TPage extends { worktrees: readonly RuntimeWorktreePsSummary[] }
>(
  page: TPage,
  rowSources: ReadonlyMap<string, RuntimeWorktreeAgentSource>,
  {
    input,
    records
  }: {
    input: Pick<TerminalInput, 'getTerminalInteractiveWait'>
    records: Pick<TerminalRecords, 'getTerminalHandleForPaneKey'>
  }
): Promise<TPage> {
  await Promise.all(
    page.worktrees.flatMap((summary) =>
      summary.agents.map(async (row) => {
        const source = rowSources.get(row.paneKey)
        // A hook handle counts only when a connected PTY confirmed it; otherwise resolve the live pane like `terminal show`.
        const handle =
          (source?.ptyId !== undefined ? source.terminalHandle : undefined) ??
          (row.hasLivePty ? records.getTerminalHandleForPaneKey(row.paneKey) : null)
        if (!handle) {
          return
        }
        const agentWait = await input.getTerminalInteractiveWait(handle)
        // Undefined means the lookup could not evaluate, so the row claims no verdict.
        if (agentWait !== undefined) {
          row.agentWait = agentWait
        }
      })
    )
  )
  return page
}
