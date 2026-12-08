import {
  AzureDevOpsIntegrationCard,
  GiteaIntegrationCard
} from '../../integrations/source-control/token-source-control-integration-cards'
import { BitbucketIntegrationCard } from '../../integrations/source-control/bitbucket-integration-card'
import {
  GitHubIntegrationCard,
  GitLabIntegrationCard
} from '../../integrations/source-control/cli-source-control-integration-cards'
import { JiraIntegrationCard } from '../../integrations/task-trackers/jira-integration-card'
import { LinearIntegrationCard } from '../../integrations/task-trackers/linear-integration-card'
import { IntegrationCardPresentationProvider } from '../../integrations/presentation/integration-card-presentation'
import { useIntegrationProviderStatusRefresh } from '../../../runtime/hosts/observations/use-integration-provider-status-refresh'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { INTEGRATION_SETTING_TARGET_IDS } from './integrations-search'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { toast } from 'sonner'
import {
  isTaskIntegrationVisible,
  type TaskIntegrationProvider
} from '../../../../../shared/work-items/task-providers'
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import type { SettingsHostScope } from '../host-scope/settings-host-scope'

// Flat presentation turns each provider into one row: -mx-4 cancels its inset, and inner rules are dropped so only rows divide.
function ProviderRow({
  id,
  children
}: {
  id?: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div
      id={id}
      data-settings-section={id}
      data-settings-row=""
      className="scroll-mt-6 [&_.border-t]:border-t-0 [&>*]:-mx-4"
    >
      {children}
    </div>
  )
}

function TaskIntegrationRow({
  provider,
  label,
  children
}: {
  provider: TaskIntegrationProvider
  label: string
  children: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const visible = useAppStore((s) => isTaskIntegrationVisible(s.settings, provider))
  const updateSettings = useAppStore((s) => s.updateSettingsOrThrow)

  return (
    <ProviderRow id={INTEGRATION_SETTING_TARGET_IDS[provider]}>
      <SettingsSwitchRow
        className="px-4"
        label={label}
        description={t(
          'settings.integrations.taskProviderVisibility',
          'Show this integration in Orca. Turning it off keeps your connection and settings.'
        )}
        checked={visible}
        onChange={() => {
          void updateSettings({ [`${provider}IntegrationVisible`]: !visible }).catch(() => {
            toast.error(
              t(
                'settings.integrations.taskProviderVisibilityFailed',
                'Could not save integration visibility.'
              )
            )
          })
        }}
      />
      {visible ? children : null}
    </ProviderRow>
  )
}

export function IntegrationsPane({
  hostScope
}: {
  /** The host the Settings Host menu names; the cards that follow it read and change that host. */
  hostScope: SettingsHostScope
}): React.JSX.Element {
  const t = useTranslate()
  useIntegrationProviderStatusRefresh(hostScope)

  return (
    <IntegrationCardPresentationProvider value="setup-guide">
      <div className="space-y-8">
        <SettingsGroup
          title={t('auto.components.settings.IntegrationsPane.298c65ecac', 'Review providers')}
          description={t(
            'auto.components.settings.IntegrationsPane.1683acbac4',
            'Connect the source hosts Orca can use for pull requests, merge requests, checks, and review status.'
          )}
        >
          <ProviderRow id={INTEGRATION_SETTING_TARGET_IDS.github}>
            <GitHubIntegrationCard />
          </ProviderRow>
          <ProviderRow id={INTEGRATION_SETTING_TARGET_IDS.gitlab}>
            <GitLabIntegrationCard />
          </ProviderRow>
          <ProviderRow id={INTEGRATION_SETTING_TARGET_IDS.bitbucket}>
            <BitbucketIntegrationCard />
          </ProviderRow>
          <ProviderRow id={INTEGRATION_SETTING_TARGET_IDS.azuredevops}>
            <AzureDevOpsIntegrationCard />
          </ProviderRow>
          <ProviderRow id={INTEGRATION_SETTING_TARGET_IDS.gitea}>
            <GiteaIntegrationCard />
          </ProviderRow>
        </SettingsGroup>

        <SettingsGroup
          title={t('auto.components.settings.IntegrationsPane.70e885705b', 'Task providers')}
          description={t(
            'auto.components.settings.IntegrationsPane.3ba07f933b',
            'Connect issue trackers Orca can use to browse tasks and start workspaces with linked context.'
          )}
        >
          <TaskIntegrationRow
            provider="linear"
            label={t('settings.integrations.showLinear', 'Show Linear in Orca')}
          >
            <LinearIntegrationCard hostScope={hostScope} />
          </TaskIntegrationRow>
          <TaskIntegrationRow
            provider="jira"
            label={t('settings.integrations.showJira', 'Show Jira in Orca')}
          >
            <JiraIntegrationCard hostScope={hostScope} />
          </TaskIntegrationRow>
        </SettingsGroup>
      </div>
    </IntegrationCardPresentationProvider>
  )
}
