import { ORCA_CLI_SKILL_NAME } from '@/lib/skills/installation/agent-feature-skill-names'
import { useActiveProjectSkillRuntime } from '@/hooks/skills/runtime/useActiveProjectSkillRuntime'
import type { LocalAgentRuntime } from '../../../lib/skills/runtime/skill-runtime-command'
import {
  GLOBAL_AGENT_SKILL_SOURCE_KINDS,
  hasInstalledAgentSkill,
  type InstalledAgentSkillState
} from '../discovery/useInstalledAgentSkills'
import { hasUnreadableAgentSkillSource } from '../discovery/installed-agent-skill-verdict'

export function useLocalCliSkillFreshnessName(agentRuntime: LocalAgentRuntime): string | undefined {
  const activeSkillRuntime = useActiveProjectSkillRuntime()
  // CLI installation belongs to this machine, never a paired host.
  return agentRuntime.runtime === 'host' && activeSkillRuntime.bundledSkillTarget?.kind === 'local'
    ? ORCA_CLI_SKILL_NAME
    : undefined
}

export type WslCliSkillStatus =
  | 'up-to-date'
  | 'update-available'
  | 'unknown'
  | 'checking'
  | 'check-failed'

export function getWslCliSkillStatus(
  skill: InstalledAgentSkillState
): WslCliSkillStatus | undefined {
  if (skill.loading) {
    return 'checking'
  }
  if (
    skill.error !== null ||
    !skill.settled ||
    skill.installedUnverifiable ||
    hasUnreadableAgentSkillSource(skill.sources, GLOBAL_AGENT_SKILL_SOURCE_KINDS)
  ) {
    return skill.installed ? 'unknown' : 'check-failed'
  }
  if (!skill.installed) {
    // An empty reply without any home roots cannot confirm an uninstall.
    return skill.sources.some((source) => source.sourceKind === 'home') ? undefined : 'check-failed'
  }
  const copies = skill.skills.filter((copy) =>
    hasInstalledAgentSkill([copy], ORCA_CLI_SKILL_NAME, {
      sourceKinds: GLOBAL_AGENT_SKILL_SOURCE_KINDS
    })
  )
  if (copies.length && copies.every((copy) => copy.wslBundledStatus === 'up-to-date')) {
    return 'up-to-date'
  }
  return copies.some((copy) => copy.wslBundledStatus === 'update-available')
    ? 'update-available'
    : 'unknown'
}
