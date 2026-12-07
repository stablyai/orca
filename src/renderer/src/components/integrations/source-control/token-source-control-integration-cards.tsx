import { ExternalLink, GitPullRequestArrow } from 'lucide-react'
import { Trans } from 'react-i18next'
import { Button } from '@/components/ui/button'
import {
  IntegrationCardDetails,
  IntegrationCardShell
} from '../presentation/integration-card-shell'
import {
  usePreflightCardStatuses,
  type ReviewProviderCardProps
} from './source-control-preflight-card-status'
import { i18n } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { tokenProviderStatusLabel } from './token-source-control-status'
import { GiteaServerUrlForm } from './GiteaServerUrlForm'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import type { SettingsHostScope } from '../../settings/host-scope/settings-host-scope'
import { ProviderHostScopeControl } from '../../provider-accounts/ProviderHostScopeControl'
import { getIntegrationHostScope } from '../../provider-accounts/provider-account-scope'
import { useScopeServerName } from '../../provider-accounts/use-provider-host-scope'
import { useIntegrationSubordinateRowClass } from '../presentation/integration-card-presentation'

// Why: placeholders keep env var names verbatim in every language; tags let translators move them.
const GITEA_ENV_NAMES = { tokenEnv: 'ORCA_GITEA_TOKEN', baseUrlEnv: 'ORCA_GITEA_API_BASE_URL' }
const GITEA_ENV_COMPONENTS = {
  tokenEnv: <span className="font-mono text-[11px]" />,
  baseUrlEnv: <span className="font-mono text-[11px]" />
}

function TokenProviderScope({ hostScope }: { hostScope: SettingsHostScope }): React.JSX.Element {
  const t = useTranslate()
  const serverName = useScopeServerName(hostScope.target)
  const className = useIntegrationSubordinateRowClass('text-xs')
  return (
    <ProviderHostScopeControl
      labelPrefix={t(
        'auto.components.settings.cli.source.control.integration.cards.account_scope_prefix',
        'Account scope'
      )}
      scope={getIntegrationHostScope(hostScope.target, serverName, t)}
      className={className}
      followsHostPicker
    />
  )
}

export function AzureDevOpsIntegrationCard({
  hostScope,
  pickedPreflight
}: ReviewProviderCardProps): React.JSX.Element {
  const t = useTranslate()
  const { statuses, unavailable, unreachableNote, refresh } = usePreflightCardStatuses(
    'azureDevOps',
    pickedPreflight
  )
  const status = unavailable ? 'unavailable' : statuses.azureDevOpsStatus
  const configured = status === 'configured'

  return (
    <IntegrationCardShell
      icon={<GitPullRequestArrow className="size-5" />}
      name="Azure DevOps"
      description={
        configured
          ? statuses.azureDevOpsAccount
            ? t(
                'auto.components.settings.token.source.control.integration.cards.ea204f5e03',
                '{{value0}} · Pull requests and build statuses',
                { value0: statuses.azureDevOpsAccount }
              )
            : statuses.azureDevOpsBaseUrl
              ? t(
                  'auto.components.settings.token.source.control.integration.cards.ea204f5e03',
                  '{{value0}} · Pull requests and build statuses',
                  { value0: statuses.azureDevOpsBaseUrl }
                )
              : t(
                  'auto.components.settings.token.source.control.integration.cards.54636c65d4',
                  'Pull requests and build statuses for detected Azure Repos'
                )
          : t(
              'auto.components.settings.token.source.control.integration.cards.0eb50d5593',
              'Pull requests and build statuses via Azure DevOps REST API tokens.'
            )
      }
      checking={status === 'checking'}
      statusTone={configured ? 'connected' : 'attention'}
      statusLabel={tokenProviderStatusLabel(
        {
          configured,
          hasAccount: Boolean(statuses.azureDevOpsAccount),
          status
        },
        t
      )}
    >
      {status !== 'checking' && !configured ? (
        <IntegrationCardDetails>
          {hostScope ? <TokenProviderScope hostScope={hostScope} /> : null}
          <p className="text-xs text-muted-foreground">
            {status === 'unavailable' ? (
              (unreachableNote ??
              t(
                'auto.components.settings.token.source.control.integration.cards.f3f47dc7de',
                'Azure DevOps status is not available in this runtime yet.'
              ))
            ) : status === 'not-configured' ? (
              <>
                {t(
                  'auto.components.settings.token.source.control.integration.cards.7bbc9c64f0',
                  'Set'
                )}{' '}
                <span className="font-mono text-[11px]">
                  {t(
                    'auto.components.settings.token.source.control.integration.cards.48842720d2',
                    'ORCA_AZURE_DEVOPS_TOKEN'
                  )}
                </span>
                {t(
                  'auto.components.settings.token.source.control.integration.cards.087feb92f1',
                  ', or set'
                )}{' '}
                <span className="font-mono text-[11px]">
                  {t(
                    'auto.components.settings.token.source.control.integration.cards.fbfd237f5e',
                    'ORCA_AZURE_DEVOPS_ACCESS_TOKEN'
                  )}
                </span>
                {t(
                  'auto.components.settings.token.source.control.integration.cards.b8a10b07c1',
                  '. Set'
                )}{' '}
                <span className="font-mono text-[11px]">
                  {t(
                    'auto.components.settings.token.source.control.integration.cards.186a6689df',
                    'ORCA_AZURE_DEVOPS_API_BASE_URL'
                  )}
                </span>{' '}
                {t(
                  'auto.components.settings.token.source.control.integration.cards.7bd345e3f6',
                  'only when Orca cannot derive the API base URL from the git remote.'
                )}
              </>
            ) : (
              t(
                'auto.components.settings.token.source.control.integration.cards.40f678df73',
                'Azure DevOps credentials are configured but could not authenticate. Check the token, API base URL, and repository permissions, then restart Orca if environment variables changed.'
              )
            )}
          </p>
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={(event) =>
                openAppHttpLink(
                  status === 'not-configured'
                    ? 'https://learn.microsoft.com/en-us/azure/devops/organizations/accounts/use-personal-access-tokens-to-authenticate'
                    : 'https://learn.microsoft.com/en-us/rest/api/azure/devops/git/pull-requests/get-pull-requests',
                  { event }
                )
              }
            >
              <ExternalLink className="size-3.5 mr-1.5" />
              {t(
                'auto.components.settings.token.source.control.integration.cards.1a9475dace',
                'Learn more'
              )}
            </Button>
            <Button variant="ghost" size="sm" onClick={refresh}>
              {t(
                'auto.components.settings.token.source.control.integration.cards.793a06e899',
                'Re-check'
              )}
            </Button>
          </div>
        </IntegrationCardDetails>
      ) : hostScope ? (
        <IntegrationCardDetails>
          <TokenProviderScope hostScope={hostScope} />
        </IntegrationCardDetails>
      ) : null}
    </IntegrationCardShell>
  )
}

export function GiteaIntegrationCard({
  hostScope,
  pickedPreflight
}: ReviewProviderCardProps): React.JSX.Element {
  const t = useTranslate()
  const { statuses, unavailable, unreachableNote, host, refresh } = usePreflightCardStatuses(
    'gitea',
    pickedPreflight
  )
  const status = unavailable ? 'unavailable' : statuses.giteaStatus
  const configured = status === 'configured'
  const ownsServerUrl = host?.target.kind === 'local'

  return (
    <IntegrationCardShell
      icon={<GitPullRequestArrow className="size-5" />}
      name="Gitea"
      description={
        configured
          ? statuses.giteaAccount
            ? t(
                'auto.components.settings.token.source.control.integration.cards.0b5242f8a2',
                '{{value0}} · Pull requests and commit statuses',
                { value0: statuses.giteaAccount }
              )
            : statuses.giteaBaseUrl
              ? t(
                  'auto.components.settings.token.source.control.integration.cards.0b5242f8a2',
                  '{{value0}} · Pull requests and commit statuses',
                  { value0: statuses.giteaBaseUrl }
                )
              : t(
                  'auto.components.settings.token.source.control.integration.cards.52f75876be',
                  'Pull requests and commit statuses for detected repositories'
                )
          : t(
              'auto.components.settings.token.source.control.integration.cards.05863d2599',
              'Pull requests and commit statuses via the Gitea REST API.'
            )
      }
      checking={status === 'checking'}
      statusTone={configured ? 'connected' : 'attention'}
      statusLabel={tokenProviderStatusLabel(
        {
          configured,
          hasAccount: Boolean(statuses.giteaAccount),
          status,
          optional: true
        },
        t
      )}
    >
      {configured && (hostScope || ownsServerUrl) ? (
        <IntegrationCardDetails>
          {hostScope ? <TokenProviderScope hostScope={hostScope} /> : null}
          {ownsServerUrl ? <GiteaServerUrlForm onSaved={refresh} /> : null}
        </IntegrationCardDetails>
      ) : null}
      {status !== 'checking' && !configured ? (
        <IntegrationCardDetails>
          {hostScope ? <TokenProviderScope hostScope={hostScope} /> : null}
          <p className="text-xs text-muted-foreground">
            {status === 'unavailable' ? (
              (unreachableNote ??
              t(
                'auto.components.settings.token.source.control.integration.cards.0613928cb3',
                'Gitea status is not available in this runtime yet.'
              ))
            ) : status === 'not-configured' ? (
              <Trans
                i18n={i18n}
                defaults={
                  !ownsServerUrl
                    ? t(
                        'settings.integrations.gitea.configureOnHostMessage',
                        'Public repositories are detected from their git remote. For private repositories, set <tokenEnv>{{tokenEnv}}</tokenEnv> and <baseUrlEnv>{{baseUrlEnv}}</baseUrlEnv> on the selected host.',
                        GITEA_ENV_NAMES
                      )
                    : statuses.giteaTokenConfigured && !statuses.giteaBaseUrl
                      ? t(
                          'settings.integrations.gitea.tokenNeedsServerUrlMessage',
                          '<tokenEnv>{{tokenEnv}}</tokenEnv> is set. Enter your Gitea server URL below (or set <baseUrlEnv>{{baseUrlEnv}}</baseUrlEnv>) so Orca only sends your token to your Gitea host.',
                          GITEA_ENV_NAMES
                        )
                      : t(
                          'settings.integrations.gitea.configureServerUrlMessage',
                          'Public repositories are detected from their git remote. Set <tokenEnv>{{tokenEnv}}</tokenEnv> and enter your Gitea server URL below (or set <baseUrlEnv>{{baseUrlEnv}}</baseUrlEnv>) for private repositories.',
                          GITEA_ENV_NAMES
                        )
                }
                values={GITEA_ENV_NAMES}
                components={GITEA_ENV_COMPONENTS}
              />
            ) : (
              t(
                'auto.components.settings.token.source.control.integration.cards.19fb419c12',
                'Gitea credentials are configured but could not authenticate. Check the token, API base URL, and repository permissions, then restart Orca if environment variables changed.'
              )
            )}
          </p>
          {ownsServerUrl && status !== 'unavailable' ? (
            <GiteaServerUrlForm onSaved={refresh} />
          ) : null}
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={(event) =>
                openAppHttpLink('https://docs.gitea.com/next/development/api-usage', { event })
              }
            >
              <ExternalLink className="size-3.5 mr-1.5" />
              {t(
                'auto.components.settings.token.source.control.integration.cards.1a9475dace',
                'Learn more'
              )}
            </Button>
            <Button variant="ghost" size="sm" onClick={refresh}>
              {t(
                'auto.components.settings.token.source.control.integration.cards.793a06e899',
                'Re-check'
              )}
            </Button>
          </div>
        </IntegrationCardDetails>
      ) : null}
    </IntegrationCardShell>
  )
}
