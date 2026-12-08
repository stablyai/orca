import type {
  DiscoveredSkill,
  SkillDiscoverySource
} from '../../../../shared/skills/discovery/skills'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import {
  getNativeChatAgentProfile,
  readsSkillSource
} from '../../../../shared/native-chat/input/commands/native-chat-agent-profiles'
import {
  isSkillInstallProviderId,
  type SkillInstallProviderId
} from '../../../../shared/skills/installation/skill-install-providers'

const skillOwnerAgent = (agent: TuiAgent): TuiAgent =>
  agent === 'claude-agent-teams' ? 'claude' : agent

export function agentReadsSkill(
  agent: TuiAgent,
  skill: DiscoveredSkill,
  sources: readonly SkillDiscoverySource[]
): boolean {
  const owner = skillOwnerAgent(agent)
  const profile = getNativeChatAgentProfile(owner)
  // Only agents Orca can install to own-folder roots should fail shared-root coverage checks.
  const reader =
    profile && (!profile.skipsSharedSkillFolders || isSkillInstallProviderId(owner))
      ? profile
      : { skillSourceOwner: owner }
  const rootPaths = skill.rootPaths?.length ? skill.rootPaths : [skill.rootPath]
  return rootPaths.some((rootPath) =>
    sources.some(
      (source) =>
        source.path === rootPath &&
        source.sourceKind !== 'repo' &&
        readsSkillSource(reader, source, skill)
    )
  )
}

/** The provider whose folders an install for `agent` targets; undefined when Orca installs none for it. */
export function skillInstallProviderForAgent(agent: TuiAgent): SkillInstallProviderId | undefined {
  const owner = skillOwnerAgent(agent)
  return isSkillInstallProviderId(owner) ? owner : undefined
}
