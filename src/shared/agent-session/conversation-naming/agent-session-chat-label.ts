import type { AgentType } from '../../agent-status/contracts/agent-status-types'
import { formatAgentTypeLabel } from '../../agent-status/presentation/agent-type-label'

/** Use the shared name table so unknown agents retain their own name instead of becoming Codex. */
export function defaultAgentChatLabel(agent: AgentType | null | undefined): string {
  return `${formatAgentTypeLabel(agent)} Chat`
}

/** Resolve a pre-work empty chat tab's icon agent and default label without touching renamed, started, or bot tabs. */
export function resolvePreWorkChatTabPresentation(args: {
  baseAgent: string | undefined
  preWorkStagedAgent: string | null
  tabLabel: string
  conversationName: string | null
  customLabel: string | null | undefined
  userNamed: boolean
  isBotChat: boolean
}): { agent: string | undefined; label: string } {
  if (args.isBotChat || !args.preWorkStagedAgent) {
    return { agent: args.baseAgent, label: args.tabLabel }
  }
  const canRewriteLabel =
    !args.conversationName &&
    !args.customLabel &&
    !args.userNamed &&
    args.tabLabel === defaultAgentChatLabel(args.baseAgent)
  return {
    agent: args.preWorkStagedAgent,
    label: canRewriteLabel ? defaultAgentChatLabel(args.preWorkStagedAgent) : args.tabLabel
  }
}
