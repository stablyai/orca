import type React from 'react'
import { RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DelayedLoadingStatus } from '@/components/ui/DelayedLoadingStatus'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { QuiboAppCard } from './QuiboAppCard'
import { QuiboAppDetail, type QuiboAppActions } from './QuiboAppDetail'
import type { QuiboOrgApps } from './quibo-org-apps'
import { useQuiboAppGithubFacts, type QuiboAppGithubFacts } from './use-quibo-app-github-facts'
import type { QuiboOpenApp } from './use-quibo-open-app'

type QuiboAppsViewProps = QuiboAppActions & {
  apps: QuiboOrgApps
  /** The organisation and computer the list is for. */
  subtitle: string
  openApp: QuiboOpenApp
}

/** Why GitHub could not be read, for the whole list; null when it is about one app only. */
function githubProblem(status: QuiboAppGithubFacts['status'], t: Translate): string | null {
  switch (status) {
    case 'not-installed':
      return t(
        'quibo.shell.apps.github.notInstalled',
        'The GitHub command line tool (gh) is not installed on the computer that has these apps, so descriptions and pull requests cannot be read.'
      )
    case 'signed-out':
      return t(
        'quibo.shell.apps.github.signedOut',
        'GitHub is signed out on the computer that has these apps. Run gh auth login there, then refresh.'
      )
    case 'needs-update':
      return t(
        'quibo.shell.apps.github.needsUpdate',
        'The computer that has these apps cannot read GitHub for this list yet. Update Quibo there.'
      )
    case 'unavailable':
      return t(
        'quibo.shell.apps.github.unavailable',
        'Could not read some apps from GitHub. It may be out of reach or limiting requests.'
      )
    case 'ready':
    case 'loading':
    case 'not-found':
    case 'not-github':
      return null
  }
}

/** The organisation's repositories; opening one shows its pull requests and secrets. */
export function QuiboAppsView({
  apps: { apps, loading, unread },
  subtitle,
  openApp,
  ...actions
}: QuiboAppsViewProps): React.JSX.Element {
  const t = useTranslate()
  const opened = apps.find(({ id }) => id === openApp.id)
  const github = useQuiboAppGithubFacts(apps, actions.computer.target, !opened)
  if (opened) {
    const back = (): void => {
      actions.drawer.close()
      openApp.close()
      requestAnimationFrame(() =>
        document.querySelector<HTMLElement>(`[data-quibo-app="${CSS.escape(opened.id)}"]`)?.focus()
      )
    }
    return (
      <div
        data-testid="quibo-apps-view"
        className="flex min-h-0 min-w-0 flex-1 flex-col bg-background text-foreground"
      >
        <QuiboAppDetail
          key={`${opened.id}:${openApp.secretsRequest}`}
          app={opened}
          initialTab={openApp.secretsRequest > 0 ? 'secrets' : 'pull-requests'}
          onBack={back}
          {...actions}
        />
      </div>
    )
  }
  const problems = new Set(
    apps.flatMap((app) => githubProblem(github.factsOf(app).status, t) ?? [])
  )
  return (
    <div
      data-testid="quibo-apps-view"
      className="min-h-0 flex-1 overflow-y-auto bg-background p-5 text-foreground scrollbar-sleek"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-lg font-semibold">{t('quibo.shell.nav.apps', 'Apps')}</h1>
          <p className="mt-0.5 text-xs text-muted-foreground">{subtitle}</p>
        </div>
        {apps.length > 0 ? (
          <Button size="xs" variant="outline" disabled={github.loading} onClick={github.refresh}>
            <RefreshCw className={github.loading ? 'animate-spin' : undefined} />
            {t('quibo.shell.apps.github.refresh', 'Refresh')}
          </Button>
        ) : null}
      </div>
      {unread.length > 0 ? (
        <p
          role="status"
          className="mt-4 rounded-md border border-status-warning-border bg-status-warning-background px-3 py-2 text-xs"
        >
          {t(
            'quibo.shell.apps.unread',
            'Apps may be missing or out of date. Could not read the list from: {{computers}}.',
            { computers: unread.join(', ') }
          )}
        </p>
      ) : null}
      {[...problems].map((problem) => (
        <p
          key={problem}
          role="status"
          className="mt-4 rounded-md border border-status-warning-border bg-status-warning-background px-3 py-2 text-xs"
        >
          {problem}
        </p>
      ))}
      {apps.length > 0 ? (
        <ul className="mt-4 grid grid-cols-[repeat(auto-fill,minmax(min(100%,17rem),1fr))] gap-3">
          {apps.map((app) => (
            <li key={app.id}>
              <QuiboAppCard
                app={app}
                facts={github.factsOf(app)}
                onOpen={() => openApp.open(app.id)}
                onOpenWorkspace={actions.onOpenWorkspace}
              />
            </li>
          ))}
        </ul>
      ) : loading ? (
        <DelayedLoadingStatus
          className="mt-5"
          label={t('quibo.shell.apps.loading', 'Loading apps…')}
        />
      ) : unread.length === 0 ? (
        <p className="mt-5 text-sm text-muted-foreground">
          {t('quibo.shell.sidebar.noRepositories', 'No repositories linked yet')}
        </p>
      ) : null}
    </div>
  )
}
