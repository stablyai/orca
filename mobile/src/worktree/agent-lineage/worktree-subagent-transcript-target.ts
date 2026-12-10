import { decodeAgentChildWorkViews } from '../../../../src/shared/agent-status/child-work/agent-status-child-work-view-wire'
import type { AgentType } from '../../../../src/shared/agent-status/contracts/agent-status-types'
import type { AgentChildRowModel } from '../../../../src/shared/agent-status/presentation/agent-child-row-model'
import type { RuntimeWorktreeAgentRow } from '../../../../src/shared/worktree/catalog/runtime-worktree-contracts'

// Providers whose child-work providerId is proven to equal the journal agentId; kilo shares the OpenCode ACP dialect.
const JOURNAL_KEYED_PROVIDERS: ReadonlySet<AgentType> = new Set<AgentType>([
  'claude',
  'codex',
  'opencode',
  'opencode2',
  'kilo'
])

// OpenCode hashes overlong child ids under this prefix; no journal key has that form.
const HASHED_ACP_CHILD_PREFIX = 'acp-child:'

/** The journal subagent id a worktree child row opens, or null to open only its parent chat. */
export function resolveWorktreeSubagentTranscriptTarget(
  childRow: Pick<AgentChildRowModel, 'kind' | 'providerId'>,
  parent: Pick<RuntimeWorktreeAgentRow, 'agentType' | 'children'>
): string | null {
  // Legacy subagent rows carry hook ids that are not proven to key the journal.
  if (decodeAgentChildWorkViews(parent.children) === undefined) {
    return null
  }
  if (parent.agentType === null || !JOURNAL_KEYED_PROVIDERS.has(parent.agentType)) {
    return null
  }
  const providerId = childRow.providerId
  if (
    childRow.kind !== 'agent' ||
    typeof providerId !== 'string' ||
    providerId.length === 0 ||
    providerId.startsWith(HASHED_ACP_CHILD_PREFIX)
  ) {
    return null
  }
  return providerId
}
