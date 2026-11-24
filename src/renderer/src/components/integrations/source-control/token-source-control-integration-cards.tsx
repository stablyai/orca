import { ExternalLink } from 'lucide-react'
import { AzureDevOpsIcon } from '../../icons/AzureDevOpsIcon'
import { Button } from '@/components/ui/button'
import {
  IntegrationCardDetails,
  IntegrationCardShell
} from '../presentation/integration-card-shell'
import {
  usePreflightCardStatuses,
  type ReviewProviderCardProps
} from './source-control-preflight-card-status'
import { useTranslate } from '@/i18n/use-translate'
import { tokenProviderStatusLabel } from './token-source-control-status'
import { RecheckButton } from './cli-source-control-integration-cards'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'

export function AzureDevOpsIntegrationCard({
  pickedPreflight
}: ReviewProviderCardProps): React.JSX.Element {
  const t = useTranslate()
  const { statuses, unavailable, unreachableNote, canRecheck, refresh } = usePreflightCardStatuses(
    'azureDevOps',
    pickedPreflight
  )
  const status = unavailable ? 'unavailable' : statuses.azureDevOpsStatus
  const configured = status === 'configured'

  return (
    <IntegrationCardShell
      icon={<AzureDevOpsIcon className="size-5" />}
      name="Azure DevOps"
      actions={
        unreachableNote ? <RecheckButton onClick={canRecheck === false ? null : refresh} /> : null
      }
      description={
        unreachableNote ??
        (configured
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
            ))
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
      {status !== 'checking' && !configured && !unreachableNote ? (
        <IntegrationCardDetails>
          <p className="text-xs text-muted-foreground">
            {status === 'unavailable' ? (
              t(
                'auto.components.settings.token.source.control.integration.cards.f3f47dc7de',
                'Azure DevOps status is not available in this runtime yet.'
              )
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
                  'for self-hosted Azure DevOps Server or when Orca cannot derive the API base URL from the git remote.'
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
      ) : configured && !statuses.azureDevOpsBaseUrl && !unreachableNote ? (
        <IntegrationCardDetails>
          <p className="text-xs text-muted-foreground">
            {t(
              'settings.integrations.azureDevOps.selfHostedBaseUrlHint',
              'For self-hosted Azure DevOps Server, also set ORCA_AZURE_DEVOPS_API_BASE_URL.'
            )}
          </p>
        </IntegrationCardDetails>
      ) : null}
    </IntegrationCardShell>
  )
}
