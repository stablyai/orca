import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import { skillInstallProviderForAgent } from '../agent-skill-coverage'
import type { BundledSkillTarget } from './bundled-skill-target'

/** Whose view of installed skills onboarding checks, and where its install goes. */
type OnboardingSkillScope = {
  agent: TuiAgent | undefined
  target: BundledSkillTarget | null
}

/** Scope readiness to the default agent so a skill only another agent reads is not Done. Chat
 *  installs for that agent (or detected local agents when none maps to a provider); Terminal adds
 *  it to the detected agents. Other hosts plan for the agents they detect. */
export function resolveOnboardingSkillScope(input: {
  selectedAgent: TuiAgent | undefined
  chat: boolean
  waitingForChatCatalog: boolean
  projectTarget: BundledSkillTarget | null
}): OnboardingSkillScope {
  const { selectedAgent, chat, waitingForChatCatalog, projectTarget } = input
  const provider = selectedAgent ? skillInstallProviderForAgent(selectedAgent) : undefined
  if (chat) {
    return {
      agent: selectedAgent,
      target: waitingForChatCatalog
        ? null
        : provider
          ? { kind: 'local', agent: provider }
          : { kind: 'local' }
    }
  }
  if (provider && projectTarget?.kind === 'local') {
    return { agent: selectedAgent, target: { kind: 'local', includeAgent: provider } }
  }
  return { agent: undefined, target: projectTarget }
}
