import { useTranslate } from '@/i18n/use-translate'
import { SettingsGroup } from '../../section-layout/SettingsGroup'
import { AGENT_PERMISSIONS_SECTION_ID } from '../agents-search'
import { AGENT_DEFAULT_SECTION_ID } from './default-agent-search'

export function AgentLaunchDefaultsGroup({
  description,
  defaultAgent,
  permissions
}: {
  description?: string
  defaultAgent: React.ReactNode
  permissions: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <SettingsGroup
      title={t('settings.agents.newAgentsTitle', 'New agents')}
      description={
        description ??
        t('settings.agents.hostDefaults', 'Defaults for new agents on the selected host.')
      }
    >
      <div id={AGENT_DEFAULT_SECTION_ID} data-settings-row="" className="py-3">
        {defaultAgent}
      </div>
      <div id={AGENT_PERMISSIONS_SECTION_ID} data-settings-row="" className="py-3">
        {permissions}
      </div>
    </SettingsGroup>
  )
}
