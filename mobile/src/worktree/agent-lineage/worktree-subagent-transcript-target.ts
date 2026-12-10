import type { AgentChildRowModel } from '../../../../src/shared/agent-status/presentation/agent-child-row-model'
import type { RuntimeWorktreeAgentRow } from '../../../../src/shared/worktree/catalog/runtime-worktree-contracts'

/** The journal subagent id a worktree child row opens, or null to open only its parent chat. */
export function resolveWorktreeSubagentTranscriptTarget(
  childRow: Pick<AgentChildRowModel, 'kind' | 'providerId'>,
  parent: Pick<RuntimeWorktreeAgentRow, 'agentType' | 'children'>
): string | null {
  // Contract stub (T05); T06 replaces this body.
  void childRow
  void parent
  return null
}
