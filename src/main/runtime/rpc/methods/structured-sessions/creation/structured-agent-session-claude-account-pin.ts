import { agentSessionRefusalError } from '../../../../../../shared/agent-session/failures/agent-session-wire-refusals'
import { isPinnableClaudeAccountId } from '../../../../../../shared/claude/project-claude-account-preference'
import type { StructuredAgentId } from '../../../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { resolveProjectClaudeAccount } from '../../../../../claude-accounts/project-claude-account-resolution'
import type { OrcaRuntimeService } from '../../../../orca-runtime'

export function refuseStructuredClaudeCreateInPinnedProject(args: {
  runtime: Pick<OrcaRuntimeService, 'listRepos'>
  agent: StructuredAgentId
  workspaceId: string
}): void {
  if (args.agent !== 'claude') {
    return
  }
  const repos = args.runtime.listRepos()
  const pinned = resolveProjectClaudeAccount({
    getRepo: (repoId) => repos.find((repo) => repo.id === repoId),
    worktreeId: args.workspaceId
  })
  if (isPinnableClaudeAccountId(pinned)) {
    throw agentSessionRefusalError(
      'agent_session_operation_invalid',
      { reason: 'projectClaudeAccountPinned' },
      "This project is pinned to a Claude account, which chats can't use yet. Open it in a terminal instead."
    )
  }
}
