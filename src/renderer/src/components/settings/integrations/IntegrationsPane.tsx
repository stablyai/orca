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
import { usePickedPreflightCardStatuses } from '../../integrations/source-control/source-control-preflight-card-status'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { useIntegrationProviderStatusRefresh } from '../../../runtime/hosts/observations/use-integration-provider-status-refresh'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { INTEGRATION_SETTING_TARGET_IDS } from './integrations-search'
import { useTranslate } from '@/i18n/use-translate'
import type { SettingsHostScope } from '../host-scope/settings-host-scope'

// Flat presentation turns each provider into one row: -mx-4 cancels its inset, and inner rules are dropped so only rows divide.
function ProviderRow({
  id,
  children
}: {
  /** Search anchor; task-provider cards carry their own. */
  id?: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div id={id} data-settings-row="" className="scroll-mt-6 [&_.border-t]:border-t-0 [&>*]:-mx-4">
      {children}
    </div>
  )
}

export function IntegrationsPane({
  hostScope
}: {
  /** The host the Settings Host menu names; the cards that follow it read and change that host. */
  hostScope: SettingsHostScope
}): React.JSX.Element {
  const t = useTranslate()
  const reviewHostScope = isWebClientLocation() ? undefined : hostScope
  const usesStorePreflight = useIntegrationProviderStatusRefresh(hostScope, reviewHostScope)
  const pickedPreflight = usePickedPreflightCardStatuses(
    usesStorePreflight ? undefined : reviewHostScope
  )
  const reviewCardProps = { hostScope: reviewHostScope, pickedPreflight }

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
            <GitHubIntegrationCard {...reviewCardProps} />
          </ProviderRow>
          <ProviderRow id={INTEGRATION_SETTING_TARGET_IDS.gitlab}>
            <GitLabIntegrationCard {...reviewCardProps} />
          </ProviderRow>
          <ProviderRow id={INTEGRATION_SETTING_TARGET_IDS.bitbucket}>
            <BitbucketIntegrationCard {...reviewCardProps} />
          </ProviderRow>
          <ProviderRow id={INTEGRATION_SETTING_TARGET_IDS.azuredevops}>
            <AzureDevOpsIntegrationCard {...reviewCardProps} />
          </ProviderRow>
          <ProviderRow id={INTEGRATION_SETTING_TARGET_IDS.gitea}>
            <GiteaIntegrationCard {...reviewCardProps} />
          </ProviderRow>
        </SettingsGroup>

        <SettingsGroup
          title={t('auto.components.settings.IntegrationsPane.70e885705b', 'Task providers')}
          description={t(
            'auto.components.settings.IntegrationsPane.3ba07f933b',
            'Connect issue trackers Orca can use to browse tasks and start workspaces with linked context.'
          )}
        >
          <ProviderRow>
            <LinearIntegrationCard hostScope={hostScope} />
          </ProviderRow>
          <ProviderRow>
            <JiraIntegrationCard hostScope={hostScope} />
          </ProviderRow>
        </SettingsGroup>
      </div>
    </IntegrationCardPresentationProvider>
  )
}
