// COMPAT(wsl-bridge): removed when WSL runs as an orcad host.
import { IntegrationStatusPill } from '@/components/integrations/presentation/integration-status-pill'
import { SkillFreshnessStatusPill } from '@/components/skills/freshness/SkillFreshnessStatusPill'
import { useTranslate } from '@/i18n/use-translate'

export function WslSkillSetupStatusPill({
  setupFailed,
  installed,
  loading,
  freshnessSkillName,
  hideCurrent
}: {
  setupFailed: boolean
  installed: boolean
  loading: boolean
  freshnessSkillName: string | undefined
  hideCurrent: boolean
}): React.JSX.Element {
  const t = useTranslate()
  if (setupFailed) {
    return (
      <IntegrationStatusPill tone="attention">
        {t('auto.components.settings.AgentSkillSetupPanel.setupFailed', 'Setup failed')}
      </IntegrationStatusPill>
    )
  }
  if (!installed) {
    return loading ? (
      <IntegrationStatusPill tone="neutral">
        {t('auto.components.settings.AgentSkillSetupPanel.68a468752e', 'Checking...')}
      </IntegrationStatusPill>
    ) : (
      <IntegrationStatusPill tone="attention">
        {t('auto.components.settings.AgentSkillSetupPanel.5289300939', 'Not installed')}
      </IntegrationStatusPill>
    )
  }
  return freshnessSkillName ? (
    <SkillFreshnessStatusPill skillName={freshnessSkillName} hideCurrent={hideCurrent} />
  ) : (
    <IntegrationStatusPill tone="connected">
      {t('auto.components.settings.AgentSkillSetupPanel.9fcebceb2a', 'Installed')}
    </IntegrationStatusPill>
  )
}
