import { IntegrationStatusPill } from '@/components/integrations/presentation/integration-status-pill'
import { SkillUnsupportedStatusPill } from '@/components/skills/freshness/SkillFreshnessStatusPill'
import type { BundledSkillInstallActionState } from '@/hooks/skills/installation/use-bundled-skill-install-action'
import { useTranslate } from '@/i18n/use-translate'

export function LinearSkillStatusPill({
  action,
  installed,
  loading
}: {
  action: BundledSkillInstallActionState
  installed: boolean
  loading: boolean
}): React.JSX.Element {
  const t = useTranslate()
  if (action.kind === 'unsupported') {
    return <SkillUnsupportedStatusPill reason={action.reason} />
  }
  if (action.kind === 'attention') {
    return (
      <IntegrationStatusPill tone="attention">
        {t('auto.components.skills.skillPlanOpCopy.needsAttention', 'Needs attention')}
      </IntegrationStatusPill>
    )
  }
  if (loading) {
    return (
      <IntegrationStatusPill tone="neutral">
        {t('auto.components.settings.linear.agent.skill.install.cta.checking', 'Checking...')}
      </IntegrationStatusPill>
    )
  }
  return installed || action.kind === 'none' ? (
    <IntegrationStatusPill tone="connected">
      {t('auto.components.settings.linear.agent.skill.install.cta.installed', 'Installed')}
    </IntegrationStatusPill>
  ) : (
    <IntegrationStatusPill tone="attention">
      {t('auto.components.settings.linear.agent.skill.install.cta.notInstalled', 'Not installed')}
    </IntegrationStatusPill>
  )
}
