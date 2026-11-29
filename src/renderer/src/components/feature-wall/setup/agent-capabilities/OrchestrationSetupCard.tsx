import type { JSX } from 'react'
import { ORCHESTRATION_SKILL_NAME } from '@/lib/skills/installation/agent-feature-skill-names'
import type { InstalledAgentSkillState } from '@/hooks/skills/discovery/useInstalledAgentSkills'
import { useActiveProjectSkillRuntime } from '@/hooks/skills/runtime/useActiveProjectSkillRuntime'
import { AgentSkillSetupPanel } from '../../../skills/setup/AgentSkillSetupPanel'
import { useAppStore } from '@/store/index'
import { useTranslate } from '@/i18n/use-translate'

export function OrchestrationSetupCard(props: {
  compact?: boolean
  skill: InstalledAgentSkillState
}): JSX.Element {
  const t = useTranslate()
  const { compact, skill } = props
  const activeSkillRuntime = useActiveProjectSkillRuntime()

  const setupPanel = (
    <AgentSkillSetupPanel
      className={compact ? 'w-full max-w-[520px]' : undefined}
      title={t('auto.components.settings.OrchestrationSetupCard.2777ff0fdc', 'Orchestration skill')}
      description={t(
        'auto.components.settings.OrchestrationSetupCard.e7d2a5146c',
        'Enables agents to hand off context and coordinate work through Kairo.'
      )}
      skillNames={[ORCHESTRATION_SKILL_NAME]}
      installed={skill.installed}
      loading={skill.loading}
      error={activeSkillRuntime.installDisabledReason ?? skill.error}
      installDisabled={Boolean(activeSkillRuntime.installDisabledReason)}
      onBeforeInstall={() => {
        useAppStore.getState().recordFeatureInteraction('agent-orchestration-setup')
      }}
      onRecheck={skill.refresh}
      freshnessSkillName={
        activeSkillRuntime.canUseSkillFreshness ? ORCHESTRATION_SKILL_NAME : undefined
      }
    />
  )

  if (compact) {
    return <div className="flex min-h-24 flex-1 items-center justify-center">{setupPanel}</div>
  }
  return <div className="flex">{setupPanel}</div>
}
