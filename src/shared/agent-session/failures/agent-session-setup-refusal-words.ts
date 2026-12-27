// What a chat says when its agent can't start on this host until the person changes something there.
import { tuiAgentDisplayName } from '../../agent-launch/catalog/tui-agent-display-names'
import type { AgentSessionFailureCopyId } from './agent-session-failure-copy'
import { agent } from './agent-session-attachment-failure-words'
import type { Sentence } from './agent-session-failure-words'

export function namingAgent(id: AgentSessionFailureCopyId): Sentence {
  return (context, _fact, _surface, say) => say(id, agent(say, context))
}

export const SETUP_REFUSAL_SENTENCES = {
  managedAccountEnvOverride: (_context, _fact, _surface, say) => say('managedAccountEnvOverride'),
  accountSwitchInProgress: namingAgent('accountSwitchInProgress'),
  launchFolderMissing: (_context, _fact, _surface, say) => say('launchFolderMissing'),
  historyInOtherAccount: (_context, _fact, _surface, say) => say('historyInOtherAccount'),
  claudeAccountFolderMissing: (_context, _fact, _surface, say) => say('claudeAccountFolderMissing'),
  claudeAccountSetupFailed: (_context, _fact, _surface, say) => say('claudeAccountSetupFailed'),
  claudeBotAccountUnavailable: (_context, _fact, _surface, say) =>
    say('claudeBotAccountUnavailable'),
  codexSystemHomeMissing: (_context, _fact, _surface, say) => say('codexSystemHomeMissing'),
  claudeEffortInvalid: (_context, _fact, _surface, say) => say('claudeEffortInvalid'),
  runtimeNotInstalled: namingAgent('runtimeNotInstalled'),
  autoPermissionUnavailable: namingAgent('autoPermissionUnavailable'),
  fullAccessAsRoot: namingAgent('fullAccessAsRoot'),
  botToolsNeedStatusHooks: namingAgent('botToolsNeedStatusHooks'),
  botToolsGatewayOutdated: namingAgent('botToolsGatewayOutdated'),
  conversationOpenInTerminal: namingAgent('conversationOpenInTerminal'),
  conversationOpenElsewhere: (_context, _fact, _surface, say) => say('conversationOpenElsewhere'),
  conversationHeldByOrcaServer: (_context, _fact, _surface, say) =>
    say('conversationHeldByOrcaServer'),
  agentSwitchFailed: (context, fact, _surface, say) => {
    const from = agent(say, context)
    if (!fact.agentSwitch) {
      return say('agentSwitchFailed', from)
    }
    const targetAgent = tuiAgentDisplayName(fact.agentSwitch.toAgent) ?? fact.agentSwitch.toAgent
    const values = { ...from, targetAgent }
    if (fact.agentSwitch.cause === 'unavailable') {
      return say('agentSwitchUnavailable', values)
    }
    if (fact.agentSwitch.cause === 'noAccount') {
      return say('agentSwitchNoAccount', values)
    }
    return say('agentSwitchDropsApprovals', values)
  }
} satisfies Record<string, Sentence>
