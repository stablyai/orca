import { ExternalLink, Github, Gitlab, Terminal } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Collapse } from '@/components/ui/collapse'
import { defaultScopeHost } from '@/runtime/hosts/selection/default-creation-host'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  IntegrationCardDetails,
  IntegrationCardShell
} from '../presentation/integration-card-shell'
import {
  useIntegrationCommandRowClass,
  useIntegrationSubordinateRowClass
} from '../presentation/integration-card-presentation'
import { ProviderHostScopeControl } from '../../provider-accounts/ProviderHostScopeControl'
import {
  usePreflightCardStatuses,
  type ReviewProviderCardProps
} from './source-control-preflight-card-status'
import { usePreflightHostScope } from './preflight-host-scope'
import type { PreflightStatusHost } from '@/store/slices/preflight/preflight'
import { translate } from '@/i18n/i18n'
import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import type { SettingsHostScope } from '@/runtime/hosts/selection/settings-host-scope'

function integrationStatusLabel(
  status: 'connected' | 'unavailable' | 'not-installed' | 'not-authenticated' | 'checking',
  t: Translate = translate
): string {
  switch (status) {
    case 'connected':
      return t(
        'auto.components.settings.cli.source.control.integration.cards.statusConnected',
        'Connected'
      )
    case 'unavailable':
      return t(
        'auto.components.settings.cli.source.control.integration.cards.statusUnavailable',
        'Unavailable'
      )
    case 'not-installed':
      return t(
        'auto.components.settings.cli.source.control.integration.cards.statusNotInstalled',
        'Not installed'
      )
    case 'not-authenticated':
      return t(
        'auto.components.settings.cli.source.control.integration.cards.statusNotAuthenticated',
        'Not authenticated'
      )
    case 'checking':
      return ''
  }
}

/** Asks the host again, in the card's action slot. */
export function RecheckButton({
  onClick
}: {
  /** Null when a retry cannot reach anything, such as a server that is no longer saved. */
  onClick: (() => void) | null
}): React.JSX.Element | null {
  const t = useTranslate()
  if (!onClick) {
    return null
  }
  return (
    <Button variant="outline" size="sm" onClick={onClick}>
      {t('auto.components.settings.cli.source.control.integration.cards.d5b3be8ecd', 'Re-check')}
    </Button>
  )
}

function ProviderAccountScopeDetails({
  host,
  hostScope,
  children
}: {
  host: PreflightStatusHost | null
  hostScope?: SettingsHostScope
  children?: React.ReactNode
}): React.JSX.Element | null {
  const t = useTranslate()
  const settings = useAppStoreKey('settings')
  // Why the preflight host: the status badge comes from it, which may be the open workspace's server.
  const accountScope = usePreflightHostScope(
    host,
    defaultScopeHost(settings),
    t(
      'auto.components.settings.cli.source.control.integration.cards.scopeFollowsWorkspace',
      'Checked with the CLI on the host that runs the open workspace.'
    )
  )
  const subordinateRowClass = useIntegrationSubordinateRowClass('text-xs')
  const hasChildren = Boolean(children)
  // Under the Settings Host menu the menu names the host, so the card says nothing of it.
  if (hostScope) {
    return (
      <Collapse open={hasChildren}>
        <div className="pt-4">
          <IntegrationCardDetails className="mt-0">{children}</IntegrationCardDetails>
        </div>
      </Collapse>
    )
  }
  return (
    <IntegrationCardDetails>
      <ProviderHostScopeControl
        labelPrefix={t(
          'auto.components.settings.cli.source.control.integration.cards.account_scope_prefix',
          'Account scope'
        )}
        scope={accountScope}
        className={subordinateRowClass}
      />
      <Collapse open={hasChildren}>
        <div className="space-y-2">{children}</div>
      </Collapse>
    </IntegrationCardDetails>
  )
}

export function GitHubIntegrationCard({
  hostScope,
  pickedPreflight
}: ReviewProviderCardProps): React.JSX.Element {
  const t = useTranslate()
  const { statuses, unavailable, unreachableNote, canRecheck, host, refresh } =
    usePreflightCardStatuses('gh', pickedPreflight)
  const status = unavailable ? 'unavailable' : statuses.ghStatus
  const connected = status === 'connected'
  const commandRowClass = useIntegrationCommandRowClass()

  return (
    <IntegrationCardShell
      icon={<Github className="size-5" />}
      name="GitHub"
      actions={
        unreachableNote ? <RecheckButton onClick={canRecheck === false ? null : refresh} /> : null
      }
      description={
        unreachableNote ?? (
          <>
            {t(
              'auto.components.settings.cli.source.control.integration.cards.b4d900e7f1',
              'Pull requests, issues, and checks via the'
            )}{' '}
            <span className="font-mono text-[11px]">
              {t('auto.components.settings.cli.source.control.integration.cards.6b2cfb52b4', 'gh')}
            </span>{' '}
            {t('auto.components.settings.cli.source.control.integration.cards.a47f71e357', 'CLI.')}
          </>
        )
      }
      checking={status === 'checking'}
      statusTone={connected ? 'connected' : 'attention'}
      statusLabel={integrationStatusLabel(status, t)}
    >
      <ProviderAccountScopeDetails host={host} hostScope={hostScope}>
        {status !== 'checking' && !connected && !unreachableNote ? (
          status === 'unavailable' ? (
            <>
              <p className="text-xs text-muted-foreground">
                {t(
                  'auto.components.settings.cli.source.control.integration.cards.6f30fc4216',
                  'GitHub CLI status is not available in this runtime yet.'
                )}
              </p>
              <Button variant="ghost" size="sm" onClick={refresh}>
                {t(
                  'auto.components.settings.cli.source.control.integration.cards.d5b3be8ecd',
                  'Re-check'
                )}
              </Button>
            </>
          ) : status === 'not-installed' ? (
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={(event) => openAppHttpLink('https://cli.github.com', { event })}
              >
                <ExternalLink className="size-3.5 mr-1.5" />
                {t(
                  'auto.components.settings.cli.source.control.integration.cards.7755c28af5',
                  'Install GitHub CLI'
                )}
              </Button>
              <Button variant="ghost" size="sm" onClick={refresh}>
                {t(
                  'auto.components.settings.cli.source.control.integration.cards.d5b3be8ecd',
                  'Re-check'
                )}
              </Button>
            </div>
          ) : (
            <>
              <div className={commandRowClass}>
                <Terminal className="size-3.5 shrink-0 text-muted-foreground" />
                {t(
                  'auto.components.settings.cli.source.control.integration.cards.8d90249d22',
                  'gh auth login'
                )}
              </div>
              <div className="flex items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={(event) =>
                    openAppHttpLink('https://cli.github.com/manual/gh_auth_login', { event })
                  }
                >
                  <ExternalLink className="size-3.5 mr-1.5" />
                  {t(
                    'auto.components.settings.cli.source.control.integration.cards.8cbc39f862',
                    'Learn more'
                  )}
                </Button>
                <Button variant="ghost" size="sm" onClick={refresh}>
                  {t(
                    'auto.components.settings.cli.source.control.integration.cards.d5b3be8ecd',
                    'Re-check'
                  )}
                </Button>
              </div>
            </>
          )
        ) : null}
      </ProviderAccountScopeDetails>
    </IntegrationCardShell>
  )
}

export function GitLabIntegrationCard({
  hostScope,
  pickedPreflight
}: ReviewProviderCardProps): React.JSX.Element {
  const t = useTranslate()
  const { statuses, unavailable, unreachableNote, canRecheck, host, refresh } =
    usePreflightCardStatuses('glab', pickedPreflight)
  const status = unavailable ? 'unavailable' : statuses.glabStatus
  const connected = status === 'connected'
  const intlLocale = useIntlLocale()
  const commandRowClass = useIntegrationCommandRowClass()

  return (
    <IntegrationCardShell
      icon={<Gitlab className="size-5" />}
      name="GitLab"
      actions={
        unreachableNote || connected ? (
          <RecheckButton onClick={canRecheck === false ? null : refresh} />
        ) : null
      }
      description={
        unreachableNote ??
        (statuses.glabHosts.length > 0 ? (
          t(
            'settings.integrations.gitlab.signedInHosts',
            '{{hosts}} · Merge requests, issues, todos, and pipelines',
            { hosts: new Intl.ListFormat(intlLocale).format(statuses.glabHosts) }
          )
        ) : (
          <>
            {t(
              'auto.components.settings.cli.source.control.integration.cards.1f2b347bd3',
              'Merge requests, issues, todos, and pipelines via the'
            )}{' '}
            <span className="font-mono text-[11px]">
              {t(
                'auto.components.settings.cli.source.control.integration.cards.2a6b359e75',
                'glab'
              )}
            </span>{' '}
            {t('auto.components.settings.cli.source.control.integration.cards.a47f71e357', 'CLI.')}
          </>
        ))
      }
      checking={status === 'checking'}
      statusTone={connected ? 'connected' : 'attention'}
      statusLabel={integrationStatusLabel(status, t)}
    >
      <ProviderAccountScopeDetails host={host} hostScope={hostScope}>
        {status !== 'checking' && !connected && !unreachableNote ? (
          status === 'unavailable' ? (
            <>
              <p className="text-xs text-muted-foreground">
                {t(
                  'auto.components.settings.cli.source.control.integration.cards.faddeb763d',
                  'GitLab CLI status is not available in this runtime yet.'
                )}
              </p>
              <Button variant="ghost" size="sm" onClick={refresh}>
                {t(
                  'auto.components.settings.cli.source.control.integration.cards.d5b3be8ecd',
                  'Re-check'
                )}
              </Button>
            </>
          ) : status === 'not-installed' ? (
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={(event) =>
                  openAppHttpLink('https://gitlab.com/gitlab-org/cli#installation', { event })
                }
              >
                <ExternalLink className="size-3.5 mr-1.5" />
                {t(
                  'auto.components.settings.cli.source.control.integration.cards.54a640af7a',
                  'Install GitLab CLI'
                )}
              </Button>
              <Button variant="ghost" size="sm" onClick={refresh}>
                {t(
                  'auto.components.settings.cli.source.control.integration.cards.d5b3be8ecd',
                  'Re-check'
                )}
              </Button>
            </div>
          ) : (
            <>
              <div className={commandRowClass}>
                <Terminal className="size-3.5 shrink-0 text-muted-foreground" />
                {t(
                  'auto.components.settings.cli.source.control.integration.cards.707180d09c',
                  'glab auth login'
                )}
              </div>
              <div className="flex items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={(event) =>
                    openAppHttpLink(
                      'https://gitlab.com/gitlab-org/cli/-/blob/main/docs/source/auth/login.md',
                      { event }
                    )
                  }
                >
                  <ExternalLink className="size-3.5 mr-1.5" />
                  {t(
                    'auto.components.settings.cli.source.control.integration.cards.8cbc39f862',
                    'Learn more'
                  )}
                </Button>
                <Button variant="ghost" size="sm" onClick={refresh}>
                  {t(
                    'auto.components.settings.cli.source.control.integration.cards.d5b3be8ecd',
                    'Re-check'
                  )}
                </Button>
              </div>
            </>
          )
        ) : null}
      </ProviderAccountScopeDetails>
    </IntegrationCardShell>
  )
}
