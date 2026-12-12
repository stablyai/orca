import { ExternalLink, Github, Gitlab, Terminal } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { GitHubCliPath } from './GitHubCliPath'
import { getRendererAppPlatform } from '@/app-shell/platform/renderer-app-platform'
import { quotePowerShellLiteral } from '../../../../../shared/shell/launch/powershell-native-argument'
import { quotePosixShell } from '../../../../../shared/shell/launch/shell-argument-quoting'
import { defaultScopeHost } from '@/runtime/hosts/selection/default-creation-host'
import { useAppStore } from '@/store/index'
import {
  IntegrationCardDetails,
  IntegrationCardShell
} from '../presentation/integration-card-shell'
import {
  useIntegrationCommandRowClass,
  useIntegrationSubordinateRowClass
} from '../presentation/integration-card-presentation'
import { ProviderHostScopeControl } from '../../provider-accounts/ProviderHostScopeControl'
import { usePreflightCardStatuses } from './source-control-preflight-card-status'
import { usePreflightHostScope } from './preflight-host-scope'
import type { PreflightStatusHost } from '@/store/slices/preflight/preflight'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'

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

function ProviderAccountScopeDetails({
  host,
  children
}: {
  host: PreflightStatusHost | null
  children?: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const settings = useAppStore((s) => s.settings)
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
      {children}
    </IntegrationCardDetails>
  )
}

function ghLoginCommand(path: string): string {
  const program =
    getRendererAppPlatform() === 'win32'
      ? `& ${quotePowerShellLiteral(path)}`
      : quotePosixShell(path)
  return `${program} auth login`
}

export function GitHubIntegrationCard(): React.JSX.Element {
  const t = useTranslate()
  const { statuses, unavailable, host, refresh } = usePreflightCardStatuses('gh')
  const configuredPath = useAppStore((s) => s.preflightStatus?.gh?.customPath)
  const ghPath = host?.target.kind === 'local' ? configuredPath : undefined
  const status = unavailable ? 'unavailable' : statuses.ghStatus
  const connected = status === 'connected'
  const commandRowClass = useIntegrationCommandRowClass()

  return (
    <IntegrationCardShell
      icon={<Github className="size-5" />}
      name="GitHub"
      description={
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
      }
      checking={status === 'checking'}
      statusTone={connected ? 'connected' : 'attention'}
      statusLabel={integrationStatusLabel(
        ghPath && status === 'not-installed' ? 'unavailable' : status,
        t
      )}
    >
      <ProviderAccountScopeDetails host={host}>
        {ghPath !== undefined && (
          <GitHubCliPath
            path={ghPath}
            checking={status === 'checking'}
            connected={connected}
            refresh={refresh}
          />
        )}
        {status !== 'checking' && !connected ? (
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
          ) : status === 'not-installed' && ghPath ? (
            <>
              <p className="text-xs text-muted-foreground">
                {t(
                  'settings.integrations.ghPath.unavailable',
                  'The selected GitHub CLI could not run. Choose another file or use automatic detection.'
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
            <>
              <p className="text-xs text-muted-foreground">
                {t(
                  'auto.components.settings.cli.source.control.integration.cards.23cb5a0dee',
                  'Install the GitHub CLI to enable pull requests, issues, and checks.'
                )}
              </p>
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
            </>
          ) : (
            <>
              <p className="text-xs text-muted-foreground">
                {t(
                  'auto.components.settings.cli.source.control.integration.cards.2e44dda68a',
                  'The GitHub CLI is installed but not authenticated. Run this command in a terminal:'
                )}
              </p>
              <div className={commandRowClass}>
                <Terminal className="size-3.5 shrink-0 text-muted-foreground" />
                {ghPath ? (
                  <code className="break-all select-text">{ghLoginCommand(ghPath)}</code>
                ) : (
                  t(
                    'auto.components.settings.cli.source.control.integration.cards.8d90249d22',
                    'gh auth login'
                  )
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

export function GitLabIntegrationCard(): React.JSX.Element {
  const t = useTranslate()
  const { statuses, unavailable, host, refresh } = usePreflightCardStatuses('glab')
  const status = unavailable ? 'unavailable' : statuses.glabStatus
  const connected = status === 'connected'
  const commandRowClass = useIntegrationCommandRowClass()

  return (
    <IntegrationCardShell
      icon={<Gitlab className="size-5" />}
      name="GitLab"
      description={
        <>
          {t(
            'auto.components.settings.cli.source.control.integration.cards.1f2b347bd3',
            'Merge requests, issues, todos, and pipelines via the'
          )}{' '}
          <span className="font-mono text-[11px]">
            {t('auto.components.settings.cli.source.control.integration.cards.2a6b359e75', 'glab')}
          </span>{' '}
          {t('auto.components.settings.cli.source.control.integration.cards.a47f71e357', 'CLI.')}
        </>
      }
      checking={status === 'checking'}
      statusTone={connected ? 'connected' : 'attention'}
      statusLabel={integrationStatusLabel(status, t)}
    >
      <ProviderAccountScopeDetails host={host}>
        {status !== 'checking' && !connected ? (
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
            <>
              <p className="text-xs text-muted-foreground">
                {t(
                  'auto.components.settings.cli.source.control.integration.cards.b56fd5676a',
                  'Install the GitLab CLI to enable merge requests, issues, and pipelines.'
                )}
              </p>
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
            </>
          ) : (
            <>
              <p className="text-xs text-muted-foreground">
                {t(
                  'auto.components.settings.cli.source.control.integration.cards.4be0616873',
                  'The GitLab CLI is installed but not authenticated. Run this command in a terminal:'
                )}
              </p>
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
