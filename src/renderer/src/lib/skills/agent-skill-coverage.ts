import type {
  DiscoveredSkill,
  SkillDiscoverySource
} from '../../../../shared/skills/discovery/skills'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import { optionCatalogAgent } from '../../../../shared/agent-session/options/option-catalog-agent'
import {
  getNativeChatAgentProfile,
  readsSkillSource
} from '../../../../shared/native-chat/input/commands/native-chat-agent-profiles'
import {
  isSkillInstallProviderId,
  type SkillInstallProviderId
} from '../../../../shared/skills/installation/skill-install-providers'

/** `exact` judges by the folders the agent loads, even when Orca cannot install to them. */
export function agentReadsSkill(
  agent: TuiAgent,
  skill: DiscoveredSkill,
  sources: readonly SkillDiscoverySource[],
  options: { exact?: true } = {}
): boolean {
  const owner = optionCatalogAgent(agent)
  const profile = getNativeChatAgentProfile(owner)
  // Otherwise only agents Orca can install to own-folder roots should fail shared-root coverage checks.
  const reader =
    profile &&
    (options.exact || !profile.skipsSharedSkillFolders || isSkillInstallProviderId(owner))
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
  const owner = optionCatalogAgent(agent)
  return isSkillInstallProviderId(owner) ? owner : undefined
}
