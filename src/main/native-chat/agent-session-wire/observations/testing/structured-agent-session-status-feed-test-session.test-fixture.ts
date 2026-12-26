import type { AgentSessionHandleProvider } from '../../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type { AgentSessionJournal } from '../../../agent-session-journal/store/journal-store'
import type { StructuredAgentSessionProviderChildIdentity } from '../../host/structured-agent-session-host-types'

export function indexedStatusFeedSession<P extends AgentSessionHandleProvider = 'codex'>(session: {
  journal: AgentSessionJournal
  child?: (StructuredAgentSessionProviderChildIdentity & { phase: 'starting' | 'ready' }) | null
  provider?: P
}) {
  return {
    journal: session.journal,
    ...(session.child !== undefined ? { child: session.child } : {}),
    params: {
      location: {
        executionHostId: 'local' as const,
        wslDistro: null,
        workspaceId: 'workspace-1',
        workspaceKind: 'git-worktree' as const
      },
      provider: session.provider ?? ('codex' as const)
    }
  }
}
