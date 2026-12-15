import { useEffect, useState } from 'react'
import { ExternalLink } from 'lucide-react'
import { Trans } from 'react-i18next'
import { AzureDevOpsIcon } from '../../icons/AzureDevOpsIcon'
import { GiteaIcon } from '../../icons/GiteaIcon'
import { Button } from '@/components/ui/button'
import { Collapse } from '@/components/ui/collapse'
import {
  IntegrationCardDetails,
  IntegrationCardShell
} from '../presentation/integration-card-shell'
import {
  usePreflightCardStatuses,
  type ReviewProviderCardProps
} from './source-control-preflight-card-status'
import { RecheckButton } from './cli-source-control-integration-cards'
import { i18n } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { tokenProviderStatusLabel } from './token-source-control-status'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { GiteaConnectDialog } from './gitea-connect-dialog'
import { GiteaConnectedServers } from './gitea-connected-servers'
import { GiteaServerUrlForm } from './GiteaServerUrlForm'

// Why: placeholders keep env var names verbatim in every language; tags let translators move them.
const GITEA_ENV_NAMES = { tokenEnv: 'ORCA_GITEA_TOKEN', baseUrlEnv: 'ORCA_GITEA_API_BASE_URL' }
const GITEA_ENV_COMPONENTS = {
  tokenEnv: <span className="font-mono text-[11px]" />,
  baseUrlEnv: <span className="font-mono text-[11px]" />
}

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
      <Collapse
        open={
          (status !== 'checking' && !configured && !unreachableNote) ||
          (configured && !statuses.azureDevOpsBaseUrl && !unreachableNote)
        }
      >
        <div className="pt-4">
          <IntegrationCardDetails className="mt-0">
            {configured ? (
              <p className="text-xs text-muted-foreground">
                {t(
                  'settings.integrations.azureDevOps.selfHostedBaseUrlHint',
                  'For self-hosted Azure DevOps Server, also set ORCA_AZURE_DEVOPS_API_BASE_URL.'
                )}
              </p>
            ) : (
              <>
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
              </>
            )}
          </IntegrationCardDetails>
        </div>
      </Collapse>
    </IntegrationCardShell>
  )
}

export function GiteaIntegrationCard({
  pickedPreflight
}: ReviewProviderCardProps): React.JSX.Element {
  const t = useTranslate()
  const { statuses, unavailable, unreachableNote, canRecheck, host, refresh } =
    usePreflightCardStatuses('gitea', pickedPreflight)
  const status = unavailable ? 'unavailable' : statuses.giteaStatus
  const configured = status === 'configured'
  const target = host?.target ?? null
  const hostKey = !target
    ? 'pending'
    : target.kind === 'environment'
      ? `environment:${target.environmentId}`
      : 'local'

  return (
    <IntegrationCardShell
      icon={<GiteaIcon className="size-5" />}
      name="Gitea"
      actions={
        unreachableNote ? <RecheckButton onClick={canRecheck === false ? null : refresh} /> : null
      }
      description={
        unreachableNote ??
        (configured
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
            ))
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
      <Collapse open={status !== 'checking' && (configured || !unreachableNote)}>
        <div className="pt-4">
          <IntegrationCardDetails className="mt-0">
            {configured ? (
              <GiteaServerUrlForm
                key={hostKey}
                target={target}
                envOverrideActive={statuses.giteaBaseUrlFromEnv}
                onSaved={refresh}
              />
            ) : (
              <>
                <p className="text-xs text-muted-foreground">
                  {status === 'unavailable' ? (
                    t(
                      'auto.components.settings.token.source.control.integration.cards.0613928cb3',
                      'Gitea status is not available in this runtime yet.'
                    )
                  ) : status === 'not-configured' ? (
                    <Trans
                      i18n={i18n}
                      defaults={
                        statuses.giteaTokenConfigured && !statuses.giteaBaseUrl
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
                {status !== 'unavailable' ? (
                  <GiteaServerUrlForm
                    key={hostKey}
                    target={target}
                    envOverrideActive={statuses.giteaBaseUrlFromEnv}
                    onSaved={refresh}
                  />
                ) : null}
                <div className="flex items-center gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={(event) =>
                      openAppHttpLink('https://docs.gitea.com/next/development/api-usage', {
                        event
                      })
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
              </>
            )}
          </IntegrationCardDetails>
        </div>
      </Collapse>
    </IntegrationCardShell>
  )
}

export function GiteaIntegrationCard({
  pickedPreflight
}: ReviewProviderCardProps): React.JSX.Element {
  const t = useTranslate()
  const { statuses, unavailable, unreachableNote, canRecheck, host, refresh } =
    usePreflightCardStatuses('gitea', pickedPreflight)
  const refreshGiteaStatus = appStoreActions.refreshGiteaStatus
  const hasSavedServers = useAppStoreKey(
    'giteaStatus',
    (giteaStatus) => (giteaStatus?.servers?.length ?? 0) > 0
  )
  const [connectOpen, setConnectOpen] = useState(false)
  const status = unavailable ? 'unavailable' : statuses.giteaStatus
  const configured = status === 'configured'
  const target = host?.target ?? null
  const hostKey = !target
    ? 'pending'
    : target.kind === 'environment'
      ? `environment:${target.environmentId}`
      : 'local'
  useEffect(() => {
    void refreshGiteaStatus()
  }, [refreshGiteaStatus])
  const refreshAll = (): void => {
    void refreshGiteaStatus()
    refresh()
  }

  return (
    <IntegrationCardShell
      icon={<GiteaIcon className="size-5" />}
      name="Gitea"
      description={
        unreachableNote ??
        (configured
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
            ))
      }
      checking={status === 'checking'}
      actions={
        unreachableNote ? (
          <RecheckButton onClick={canRecheck === false ? null : refresh} />
        ) : status === 'checking' || status === 'unavailable' ? null : (
          <Button
            variant={configured ? 'outline' : 'default'}
            size="sm"
            onClick={() => setConnectOpen(true)}
          >
            {hasSavedServers
              ? t('auto.components.settings.gitea.integration.card.bdcb1e773f', 'Add server')
              : t('auto.components.settings.gitea.integration.card.9ce5f12a0d', 'Connect Gitea')}
          </Button>
        )
      }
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
      {status !== 'checking' && configured ? (
        <IntegrationCardDetails>
          <GiteaServerUrlForm
            key={hostKey}
            target={target}
            envOverrideActive={statuses.giteaBaseUrlFromEnv}
            onSaved={refreshAll}
          />
        </IntegrationCardDetails>
      ) : null}
      {status !== 'checking' && !configured && !unreachableNote ? (
        <IntegrationCardDetails>
          <p className="text-xs text-muted-foreground">
            {status === 'unavailable' ? (
              t(
                'auto.components.settings.token.source.control.integration.cards.0613928cb3',
                'Gitea status is not available in this runtime yet.'
              )
            ) : status === 'not-configured' ? (
              <Trans
                i18n={i18n}
                defaults={
                  statuses.giteaTokenConfigured && !statuses.giteaBaseUrl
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
          {status !== 'unavailable' ? (
            <GiteaServerUrlForm
              key={hostKey}
              target={target}
              envOverrideActive={statuses.giteaBaseUrlFromEnv}
              onSaved={refreshAll}
            />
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
      <GiteaConnectedServers onChanged={refreshAll} />
      <GiteaConnectDialog
        open={connectOpen}
        onOpenChange={setConnectOpen}
        onConnected={refreshAll}
      />
    </IntegrationCardShell>
  )
}
