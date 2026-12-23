import type React from 'react'
import { ChevronRight, FolderGit2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DelayedLoadingStatus } from '@/components/ui/DelayedLoadingStatus'
import { useTranslate } from '@/i18n/use-translate'
import { QuiboAppDetail, QuiboAppSessionCounts, type QuiboAppActions } from './QuiboAppDetail'
import type { QuiboApp, QuiboOrgApps } from './quibo-org-apps'
import type { QuiboOpenApp } from './use-quibo-open-app'

type QuiboAppsViewProps = QuiboAppActions & {
  apps: QuiboOrgApps
  /** The organisation and computer the list is for. */
  subtitle: string
  openApp: QuiboOpenApp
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
  return (
    <div
      data-testid="quibo-apps-view"
      className="min-h-0 flex-1 overflow-y-auto bg-background p-5 text-foreground scrollbar-sleek"
    >
      <h1 className="text-lg font-semibold">{t('quibo.shell.nav.apps', 'Apps')}</h1>
      <p className="mt-0.5 text-xs text-muted-foreground">{subtitle}</p>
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
      {apps.length > 0 ? (
        <ul className="mt-4 divide-y divide-border overflow-hidden rounded-lg border border-border bg-card">
          {apps.map((app) => (
            <li key={app.id}>
              <AppRow
                app={app}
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

function AppRow({
  app,
  onOpen,
  onOpenWorkspace
}: {
  app: QuiboApp
  onOpen: () => void
  onOpenWorkspace: (worktreeId: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const { repoId, worktreeId } = app
  return (
    <div className="flex flex-wrap items-center transition-colors hover:bg-accent">
      <button
        type="button"
        data-quibo-app={app.id}
        onClick={onOpen}
        className="flex min-w-0 grow basis-60 items-center gap-3 px-3.5 py-2.5 text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      >
        <FolderGit2 className="size-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate font-medium">{app.name}</span>
        <QuiboAppSessionCounts app={app} />
        {worktreeId ? null : (
          <span className="shrink-0 text-xs text-muted-foreground">
            {repoId
              ? t('quibo.shell.apps.noWorkspaceShort', 'No open workspace')
              : t('quibo.shell.apps.notAdded', 'Not added')}
          </span>
        )}
        <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
      </button>
      {worktreeId ? (
        <Button
          size="xs"
          variant="outline"
          className="my-1.5 mr-3.5 ml-auto"
          onClick={() => onOpenWorkspace(worktreeId)}
        >
          {t('quibo.shell.apps.openWorkspace', 'Open workspace')}
        </Button>
      ) : null}
    </div>
  )
}
