import {
  COMPUTER_USE_SKILL_NAME,
  LINEAR_AGENT_SKILL_NAMES,
  ORCHESTRATION_SKILL_NAME
} from '@/lib/skills/installation/agent-feature-skill-names'
import {
  GLOBAL_AGENT_SKILL_SOURCE_KINDS,
  useInstalledAgentSkill,
  useInstalledAgentSkillNames
} from '@/hooks/skills/discovery/useInstalledAgentSkills'
import { useSkillFreshness } from '@/hooks/skills/freshness/useSkillFreshness'
import { useSettingsHostSkillRuntime } from '@/hooks/skills/runtime/use-settings-host-skill-runtime'
import type { SettingsHostScope } from '../host-scope/settings-host-scope'

/** Resolves Settings sidebar capability skill and freshness states for the selected Settings host. */
export function useSettingsCapabilitySkills(args: {
  hostScope: SettingsHostScope
  linearConnected: boolean
  showDesktopOnlySettings: boolean
}) {
  const runtime = useSettingsHostSkillRuntime(args.hostScope)
  const sharedOptions = {
    runtimeTarget: runtime.discoveryRuntimeTarget,
    discoveryTarget: runtime.discoveryTarget,
    sourceKinds: GLOBAL_AGENT_SKILL_SOURCE_KINDS
  }
  const orchestrationSkill = useInstalledAgentSkill(ORCHESTRATION_SKILL_NAME, {
    ...sharedOptions,
    enabled: runtime.available
  })
  const linearSkill = useInstalledAgentSkillNames(LINEAR_AGENT_SKILL_NAMES, {
    ...sharedOptions,
    enabled: runtime.available && args.linearConnected
  })
  const computerUseSkill = useInstalledAgentSkill(COMPUTER_USE_SKILL_NAME, {
    ...sharedOptions,
    enabled: runtime.available && args.showDesktopOnlySettings
  })
  const skillFreshnessApplies = runtime.available && runtime.bundledSkillTarget !== null
  const { plan: skillPlan } = useSkillFreshness(runtime.bundledSkillTarget)
  return {
    orchestrationSkill,
    linearSkill,
    computerUseSkill,
    skillFreshnessApplies,
    skillPlan
  }
}
