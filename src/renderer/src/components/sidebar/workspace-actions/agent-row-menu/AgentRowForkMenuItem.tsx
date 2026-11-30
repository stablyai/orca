import { useAppStore } from '@/store/index'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import { AI_VAULT_AGENTS } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import type { AgentType } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import { AiVaultSessionSurfaceSwitchMenuItems } from '@/components/right-sidebar/ai-vault/session-list/AiVaultSessionSurfaceSwitchMenuItems'
import { useNativeChatCliForkPending } from '@/components/tab-bar/session-actions/native-chat-cli-fork-pending'

type ForkArgs = {
  tab: { id: string; worktreeId: string }
  sessionId: string
  agent: AgentType
}

/** Why nothing was started: the agent went away, or this chat cannot fork here. */
export type AgentRowForkRefusal = 'gone' | 'unsupported'

/** Loads the run path and starts the fork, reporting whether anything was started. */
async function runAgentRowFork(
  { tab, sessionId, agent }: ForkArgs,
  beforeRun: () => boolean,
  onComplete: () => void
): Promise<'started' | 'stale' | AgentRowForkRefusal> {
  const loaded = await Promise.all([
    import('@/components/tab-bar/session-actions/native-chat-cli-fork-run'),
    import('@/components/tab-bar/session-actions/tab-session-history-switch')
  ]).catch(() => null)
  if (!loaded) {
    return 'unsupported'
  }
  // The row can change while the run path loads; beforeRun reports that itself.
  if (!beforeRun()) {
    return 'stale'
  }
  const [{ runNativeChatCliFork }, { resolveTabSessionHistorySubject }] = loaded
  const subject = resolveTabSessionHistorySubject(useAppStore.getState(), {
    tab,
    nativeChat: { sessionId, agent }
  })
  const vaultAgent = AI_VAULT_AGENTS.find((candidate) => candidate === agent)
  // Row Fork prepares and launches only on this computer.
  if (
    subject?.kind !== 'chat' ||
    !vaultAgent ||
    subject.request.executionHostScope !== LOCAL_EXECUTION_HOST_ID
  ) {
    return 'unsupported'
  }
  let completed = false
  // A run that starts always completes; one whose source chat is no longer current returns without completing.
  await runNativeChatCliFork({
    subject,
    tab,
    agent: vaultAgent,
    onComplete: () => {
      completed = true
      onComplete()
    }
  })
  return completed ? 'started' : 'gone'
}

/** Continue in terminal renders with the rest of the menu from the row's own Fork gate; only its
 *  run path, which carries the vault launch code, loads on select. */
export function AgentRowForkMenuItem({
  beforeRun,
  onRefused,
  onComplete,
  ...fork
}: ForkArgs & {
  /** Re-checks the row; on false it has already closed the menu and told the user. */
  beforeRun: () => boolean
  /** Nothing was started; the reason picks what the user is told. */
  onRefused: (reason: AgentRowForkRefusal) => void
  onComplete: () => void
}): React.JSX.Element | null {
  // A row's Fork is local-only, so its run is keyed to this computer's scope.
  const pending = useNativeChatCliForkPending({
    executionHostScope: LOCAL_EXECUTION_HOST_ID,
    sessionId: fork.sessionId
  })
  if (!AI_VAULT_AGENTS.some((candidate) => candidate === fork.agent)) {
    return null
  }
  return (
    <AiVaultSessionSurfaceSwitchMenuItems
      action="switch"
      menuKind="dropdown"
      tooltipSide="right"
      cliPending={pending}
      onResumeInNewCli={(event) => {
        // Keep the menu open on its spinner until the fork completes.
        event.preventDefault()
        if (!beforeRun()) {
          return
        }
        void runAgentRowFork(fork, beforeRun, onComplete).then((outcome) => {
          if (outcome === 'gone' || outcome === 'unsupported') {
            onRefused(outcome)
          }
        })
      }}
    />
  )
}
