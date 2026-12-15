import { useMemo } from 'react'
import type { SettingsHostScope } from '@/components/settings/host-scope/settings-host-scope'
import { LINEAR_AGENT_SKILL_NAMES } from '@/lib/skills/installation/agent-feature-skill-names'
import { getLinearAgentSkillUpdateTarget } from '@/lib/skills/installation/linear-agent-skill-update-target'
import type { BundledSkillTarget } from '@/lib/skills/runtime/bundled-skill-target'
import type { ProjectAgentSkillRuntime } from '@/lib/skills/runtime/project-skill-runtime'
import {
  GLOBAL_AGENT_SKILL_SOURCE_KINDS,
  useInstalledAgentSkillNames
} from '@/hooks/skills/discovery/useInstalledAgentSkills'
import { useSettingsHostSkillRuntime } from '@/hooks/skills/runtime/use-settings-host-skill-runtime'

export type LinearAgentSkillSetupState = {
  // Legacy-only installs update the legacy name.
  updateSkillName: string
  freshnessSkillName: string | undefined
  bundledSkillTarget: BundledSkillTarget | null
  terminalRuntime: ProjectAgentSkillRuntime | undefined
  available: boolean
  skillInstalled: boolean
  skillLoading: boolean
  // Keep known status through focus rescans instead of flashing Checking.
  skillChecking: boolean
  /** The scan could not vouch for "not installed", so no surface may claim it. */
  skillUnverifiable: boolean
  installDisabled: boolean
  error: string | null
  refreshSkill: () => Promise<boolean>
}

export function useLinearAgentSkillSetup(
  hostScope?: SettingsHostScope
): LinearAgentSkillSetupState {
  const activeSkillRuntime = useSettingsHostSkillRuntime(hostScope)
  const {
    installed: skillInstalled,
    loading: skillLoading,
    settled: skillSettled,
    installedUnverifiable: skillUnverifiable,
    error: skillError,
    skills: linearSkills,
    refresh: refreshSkill
  } = useInstalledAgentSkillNames(LINEAR_AGENT_SKILL_NAMES, {
    enabled: activeSkillRuntime.available,
    runtimeTarget: activeSkillRuntime.discoveryRuntimeTarget,
    discoveryTarget: activeSkillRuntime.discoveryTarget,
    sourceKinds: GLOBAL_AGENT_SKILL_SOURCE_KINDS
  })

  const updateTarget = useMemo(
    () => getLinearAgentSkillUpdateTarget(linearSkills, skillInstalled),
    [linearSkills, skillInstalled]
  )
  // Freshness cannot verify WSL, so report presence there.
  const freshnessSkillName = activeSkillRuntime.canUseSkillFreshness
    ? updateTarget.skillName
    : undefined

  const installDisabled =
    !activeSkillRuntime.available || Boolean(activeSkillRuntime.installDisabledReason)

  return {
    updateSkillName: updateTarget.skillName,
    freshnessSkillName,
    bundledSkillTarget: activeSkillRuntime.bundledSkillTarget,
    terminalRuntime: activeSkillRuntime.agentRuntime,
    available: activeSkillRuntime.available,
    skillInstalled,
    skillLoading,
    skillChecking: skillLoading && !skillSettled,
    skillUnverifiable,
    installDisabled,
    error: activeSkillRuntime.installDisabledReason ?? skillError,
    refreshSkill
  }
}
