import { useEffect, useRef, useState } from 'react'
import { ExternalLink, Github, Gitlab, Terminal } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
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
import {
  formatGitHostWebSchemesText,
  parseGitHostWebSchemesText
} from './git-host-web-schemes-text'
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

export function GitHubIntegrationCard(): React.JSX.Element {
  const t = useTranslate()
  const { statuses, unavailable, host, refresh } = usePreflightCardStatuses('gh')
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
      statusLabel={integrationStatusLabel(status, t)}
    >
      <ProviderAccountScopeDetails host={host}>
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

function GitHostWebSchemesField(): React.JSX.Element {
  const t = useTranslate()
  const schemes = useAppStore((s) => s.settings?.gitHostWebSchemes)
  const updateSettings = useAppStore((s) => s.updateSettings)
  const [draft, setDraft] = useState(() => formatGitHostWebSchemesText(schemes))
  const dirtyRef = useRef(false)
  const editGenerationRef = useRef(0)

  // A completed save returns a fresh object; never clobber text typed after that save started.
  useEffect(() => {
    if (!dirtyRef.current) {
      setDraft(formatGitHostWebSchemesText(schemes))
    }
  }, [schemes])

  const persistedText = formatGitHostWebSchemesText(schemes)
  return (
    <div className="space-y-1.5">
      <Label htmlFor="git-host-web-schemes" variant="settings">
        {t(
          'auto.components.settings.cli.source.control.integration.cards.git_host_web_schemes_label',
          'Self-hosted web URL schemes'
        )}
      </Label>
      <p className="text-xs text-muted-foreground">
        {t(
          'auto.components.settings.cli.source.control.integration.cards.git_host_web_schemes_help',
          'When git remotes use SSH but the forge web UI is HTTP-only, list one host per line as host=http (or host=https). The project remote link uses this scheme.'
        )}
      </p>
      <textarea
        id="git-host-web-schemes"
        value={draft}
        rows={3}
        spellCheck={false}
        className="w-full resize-y rounded-md border border-border bg-background px-2.5 py-2 font-mono text-xs outline-none placeholder:text-muted-foreground/70 focus-visible:ring-1 focus-visible:ring-ring"
        placeholder={t(
          'auto.components.settings.cli.source.control.integration.cards.git_host_web_schemes_placeholder',
          'gitlab.company.test=http'
        )}
        onChange={(event) => {
          dirtyRef.current = true
          editGenerationRef.current += 1
          setDraft(event.target.value)
        }}
        onFocus={() => {
          if (draft === persistedText) {
            dirtyRef.current = false
          }
        }}
        onBlur={() => {
          const submitted = draft
          const next = parseGitHostWebSchemesText(submitted)
          dirtyRef.current = true
          const generation = editGenerationRef.current
          void updateSettings({ gitHostWebSchemes: next })
            .then(() => {
              // Normalization can rewrite the text; adopt it unless the user kept typing.
              if (editGenerationRef.current === generation) {
                dirtyRef.current = false
                setDraft(formatGitHostWebSchemesText(next))
              }
            })
            .catch(() => {})
        }}
      />
    </div>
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
        <GitHostWebSchemesField />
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
