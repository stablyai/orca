import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import { useTranslate } from '../../../../i18n/use-translate'
import { SettingsSwitchRow } from '../../form-controls/SettingsFormControls'
import { AGENT_WORKSPACE_TRUST_ROW_ID } from '../agents-search'
import {
  getAgentWorkspaceTrustTitle,
  getAgentWorkspaceTrustDescription
} from './agent-workspace-trust-copy'

export function AgentWorkspaceTrustSetting({
  settings,
  updateSettings
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
}) {
  const t = useTranslate()
  const enabled = settings.agentWorkspaceTrustEnabled !== false
  return (
    <SettingsSwitchRow
      id={AGENT_WORKSPACE_TRUST_ROW_ID}
      label={getAgentWorkspaceTrustTitle(t)}
      description={getAgentWorkspaceTrustDescription(t)}
      checked={enabled}
      onChange={() => updateSettings({ agentWorkspaceTrustEnabled: !enabled })}
      ariaLabel={getAgentWorkspaceTrustTitle(t)}
    />
  )
}
