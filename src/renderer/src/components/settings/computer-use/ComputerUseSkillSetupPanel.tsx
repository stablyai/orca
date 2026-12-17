import { MonitorCog } from 'lucide-react'
import { COMPUTER_USE_SKILL_NAME } from '@/lib/skills/installation/agent-feature-skill-names'
import type { SettingsHostSkill } from '../page/use-settings-capability-skills'
import { useAppStore } from '@/store/index'
import { AgentSkillSetupPanel } from '../../skills/setup/AgentSkillSetupPanel'
import { useTranslate } from '@/i18n/use-translate'
import { SettingsHostScopeUnavailableNotice } from '../host-scope/SettingsHostScopePicker'

export function ComputerUseSkillSetupPanel({
  skill
}: {
  skill: SettingsHostSkill
}): React.JSX.Element {
  const t = useTranslate()
  if (!skill.scope.available) {
    return <SettingsHostScopeUnavailableNotice />
  }
  return (
    <AgentSkillSetupPanel
      variant="inline"
      title={t('auto.components.settings.ComputerUsePane.93255aaf18', 'Orca Computer Use skill')}
      description={t(
        'auto.components.settings.ComputerUsePane.1735461723',
        'Enables agents to inspect and operate local desktop apps.'
      )}
      skillNames={[COMPUTER_USE_SKILL_NAME]}
      target={skill.runtime.bundledSkillTarget}
      terminalRuntime={skill.runtime.agentRuntime}
      installed={skill.installed}
      loading={skill.loading}
      error={skill.runtime.installDisabledReason ?? skill.error}
      installDisabled={Boolean(skill.runtime.installDisabledReason)}
      icon={<MonitorCog className="size-5" />}
      onBeforeInstall={() => {
        useAppStore.getState().recordFeatureInteraction('computer-use-setup')
      }}
      onRecheck={skill.refresh}
      freshnessSkillName={skill.runtime.canUseSkillFreshness ? COMPUTER_USE_SKILL_NAME : undefined}
    />
  )
}
