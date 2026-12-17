import {
  COMPUTER_USE_SKILL_NAME,
  LINEAR_AGENT_SKILL_NAMES,
  ORCHESTRATION_SKILL_NAME
} from '@/lib/skills/installation/agent-feature-skill-names'
import {
  GLOBAL_AGENT_SKILL_SOURCE_KINDS,
  type InstalledAgentSkillState,
  useInstalledAgentSkill,
  useInstalledAgentSkillNames
} from '@/hooks/skills/discovery/useInstalledAgentSkills'
import { useActiveProjectSkillRuntime } from '@/hooks/skills/runtime/useActiveProjectSkillRuntime'
import { useSkillFreshness } from '@/hooks/skills/freshness/useSkillFreshness'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import type { SettingsHostScope } from '../host-scope/settings-host-scope'
import type { ProjectSkillRuntime } from '@/lib/skills/runtime/project-skill-runtime-resolution'

export type SettingsHostSkill = InstalledAgentSkillState & {
  runtime: ProjectSkillRuntime
  scope: SettingsHostScope
}

export function useSettingsCapabilitySkills(args: {
  hostScope: SettingsHostScope
  linearConnected: boolean
  showDesktopOnlySettings: boolean
}) {
  const activeSkillRuntime = useActiveProjectSkillRuntime()
  const hostSkillRuntime = useActiveProjectSkillRuntime(
    getRuntimeTargetHostId(args.hostScope.target)
  )
  const discovery = {
    enabled: args.hostScope.available,
    runtimeTarget: hostSkillRuntime.discoveryRuntimeTarget,
    discoveryTarget: hostSkillRuntime.discoveryTarget,
    sourceKinds: GLOBAL_AGENT_SKILL_SOURCE_KINDS
  }
  const orchestrationSkill = useInstalledAgentSkill(ORCHESTRATION_SKILL_NAME, discovery)
  const computerUseSkill = useInstalledAgentSkill(COMPUTER_USE_SKILL_NAME, {
    ...discovery,
    enabled: discovery.enabled && args.showDesktopOnlySettings
  })
  const linearSkill = useInstalledAgentSkillNames(LINEAR_AGENT_SKILL_NAMES, {
    enabled: args.linearConnected,
    discoveryTarget: activeSkillRuntime.discoveryTarget,
    sourceKinds: GLOBAL_AGENT_SKILL_SOURCE_KINDS
  })

  const { plan: linearSkillPlan } = useSkillFreshness(
    args.linearConnected ? activeSkillRuntime.bundledSkillTarget : null
  )
  const { plan: hostSkillPlan } = useSkillFreshness(
    args.hostScope.available && (orchestrationSkill.installed || computerUseSkill.installed)
      ? hostSkillRuntime.bundledSkillTarget
      : null
  )
  const host = { runtime: hostSkillRuntime, scope: args.hostScope }
  return {
    orchestrationSkill: { ...orchestrationSkill, ...host },
    computerUseSkill: { ...computerUseSkill, ...host },
    hostSkillPlan,
    linearSkill,
    linearSkillPlan
  }
}
