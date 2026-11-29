import {
  KAIRO_LINEAR_SKILL_NAME,
  LINEAR_AGENT_SKILL_NAMES
} from '@/lib/skills/installation/agent-feature-skill-names'
import {
  GLOBAL_AGENT_SKILL_SOURCE_KINDS,
  useInstalledAgentSkillNames
} from '@/hooks/skills/discovery/useInstalledAgentSkills'
import { useActiveProjectSkillRuntime } from '@/hooks/skills/runtime/useActiveProjectSkillRuntime'

export function useLinearAgentSkillSetup(): {
  updateSkillName: string
  freshnessSkillName: string | undefined
  skillInstalled: boolean
  skillLoading: boolean
  // Keep known status through focus rescans instead of flashing Checking.
  skillChecking: boolean
  /** The scan could not vouch for "not installed", so no surface may claim it. */
  skillUnverifiable: boolean
  installDisabled: boolean
  error: string | null
  refreshSkill: () => Promise<boolean>
} {
  const activeSkillRuntime = useActiveProjectSkillRuntime()
  const {
    installed: skillInstalled,
    loading: skillLoading,
    settled: skillSettled,
    installedUnverifiable: skillUnverifiable,
    error: skillError,
    refresh: refreshSkill
  } = useInstalledAgentSkillNames(LINEAR_AGENT_SKILL_NAMES, {
    discoveryTarget: activeSkillRuntime.discoveryTarget,
    sourceKinds: GLOBAL_AGENT_SKILL_SOURCE_KINDS
  })

  // Freshness cannot verify WSL, so report presence there.
  const freshnessSkillName = activeSkillRuntime.canUseSkillFreshness
    ? KAIRO_LINEAR_SKILL_NAME
    : undefined

  const installDisabled = Boolean(activeSkillRuntime.installDisabledReason)

  return {
    updateSkillName: KAIRO_LINEAR_SKILL_NAME,
    freshnessSkillName,
    skillInstalled,
    skillLoading,
    skillChecking: skillLoading && !skillSettled,
    skillUnverifiable,
    installDisabled,
    error: activeSkillRuntime.installDisabledReason ?? skillError,
    refreshSkill
  }
}
