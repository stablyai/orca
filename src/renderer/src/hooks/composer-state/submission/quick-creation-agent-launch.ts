import type { AgentLaunchRouteArgs } from '@/lib/agent-session/launch/routing/agent-launch-route-input'
import type { AgentLaunchChoice } from '@/lib/agent-session/launch/routing/agent-menu-selection'
import { launchPinsClaudeAccount } from '@/lib/agent-session-launch-claude-account'
import { findLaunchRepo, resolveLaunchClaudeAccountId } from '@/lib/claude-launch-account'
import { chooseClaudeLaunchAccountIdForRepo } from '@/components/claude-account-prompt/choose-claude-launch-account'
import { useAppStore } from '@/store'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import { quickLaunchRoutes } from './quick-creation-request'

export type QuickAgentLaunch = {
  /** The account the startup runs on: the prompt's pick, else the project's saved account. */
  claudeAccountId: string | undefined
  resolveRoutes: (
    request: Omit<AgentLaunchRouteArgs, 'agent' | 'workspace'> &
      Pick<AgentLaunchRouteArgs['workspace'], 'kind' | 'executionHostId'>
  ) => ReturnType<typeof quickLaunchRoutes>
}

/** Asks for the Claude account when the project wants one; null when the user cancelled. */
export async function prepareQuickAgentLaunch(
  agent: TuiAgent | null,
  repoId: string,
  launchChoice: AgentLaunchChoice | undefined
): Promise<QuickAgentLaunch | null> {
  const chosenAccountId =
    agent === 'claude' ? await chooseClaudeLaunchAccountIdForRepo(repoId) : undefined
  if (chosenAccountId === null) {
    return null
  }
  const repo = findLaunchRepo(useAppStore.getState(), { repoId })
  return {
    claudeAccountId: resolveLaunchClaudeAccountId(repo, chosenAccountId),
    resolveRoutes: ({ kind, executionHostId, ...request }) => {
      const store = useAppStore.getState()
      const args = { ...request, workspace: { kind, executionHostId, repoId } }
      // Why over the menu's pick and with no switch to chat: a chat cannot run on a pinned account.
      return agent &&
        launchPinsClaudeAccount(store, { ...args, agent, claudeAccountId: chosenAccountId })
        ? { agentLaunchRoute: 'terminal-tui' }
        : quickLaunchRoutes(store, { ...args, agent, choice: launchChoice })
    }
  }
}
