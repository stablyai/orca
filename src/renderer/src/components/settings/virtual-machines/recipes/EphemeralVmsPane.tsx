import { Server } from 'lucide-react'
import type React from 'react'
import { AgentSkillSetupPanel } from '../../../skills/setup/AgentSkillSetupPanel'
import { EphemeralVmRecipesSection } from './EphemeralVmRecipesSection'
import { EphemeralVmSkillExplanation } from './EphemeralVmSkillExplanation'
import { useTranslate } from '@/i18n/use-translate'
import { EPHEMERAL_VMS_SKILL_NAME } from '@/lib/skills/installation/agent-feature-skill-names'
import {
  GLOBAL_AGENT_SKILL_SOURCE_KINDS,
  useInstalledAgentSkill
} from '@/hooks/skills/discovery/useInstalledAgentSkills'
import { useActiveProjectSkillRuntime } from '@/hooks/skills/runtime/useActiveProjectSkillRuntime'

export function EphemeralVmsPane(): React.JSX.Element {
  const t = useTranslate()
  const activeSkillRuntime = useActiveProjectSkillRuntime()
  const {
    installed: skillDetected,
    loading: skillLoading,
    error: skillError,
    refresh: refreshSkill
  } = useInstalledAgentSkill(EPHEMERAL_VMS_SKILL_NAME, {
    discoveryTarget: activeSkillRuntime.discoveryTarget,
    sourceKinds: GLOBAL_AGENT_SKILL_SOURCE_KINDS
  })

  return (
    <div className="space-y-6" data-settings-section="ephemeral-vms">
      <AgentSkillSetupPanel
        title={t(
          'auto.components.settings.EphemeralVmsPane.cloudVmSkillTitle',
          'Cloud VM setup skill'
        )}
        description={t(
          'auto.components.settings.EphemeralVmsPane.skillDescription',
          'Sets up, builds, authenticates, and validates repo-owned environment recipes.'
        )}
        skillNames={[EPHEMERAL_VMS_SKILL_NAME]}
        installed={skillDetected}
        loading={skillLoading}
        error={activeSkillRuntime.installDisabledReason ?? skillError}
        installDisabled={Boolean(activeSkillRuntime.installDisabledReason)}
        icon={<Server className="size-5" />}
        onRecheck={refreshSkill}
        freshnessSkillName={
          activeSkillRuntime.canUseSkillFreshness ? EPHEMERAL_VMS_SKILL_NAME : undefined
        }
      />

      <EphemeralVmSkillExplanation />
      <EphemeralVmRecipesSection />
    </div>
  )
}
