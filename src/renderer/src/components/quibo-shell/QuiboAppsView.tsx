import type React from 'react'
import { ChevronDown, ChevronRight, FolderGit2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { DelayedLoadingStatus } from '@/components/ui/DelayedLoadingStatus'
import { useTranslate } from '@/i18n/use-translate'
import { QuiboAgentWaitingBadge } from './QuiboAgentWaitingBadge'
import type { QuiboApp, QuiboOrgApps } from './quibo-org-apps'
import type { QuiboComputerOption } from './quibo-shell-types'
import { formatComputerName } from './QuiboTopBar'

type QuiboAppsViewProps = {
  apps: QuiboOrgApps
  /** The organisation and computer the list is for. */
  subtitle: string
  computer: QuiboComputerOption
  onOpenWorkspace: (worktreeId: string) => void
  onAddRepository: () => void
  onNewWorkspace: (repoId: string) => void
}

const ROW =
  'flex w-full items-center gap-3 px-3.5 py-2.5 text-left text-sm outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset'

/** The organisation's repositories; opening one shows its agent sessions. */
export function QuiboAppsView({
  apps: { apps, loading, unread },
  subtitle,
  ...actions
}: QuiboAppsViewProps): React.JSX.Element {
  const t = useTranslate()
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
              <AppRow app={app} {...actions} />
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
  computer,
  onOpenWorkspace,
  onAddRepository,
  onNewWorkspace
}: Omit<QuiboAppsViewProps, 'apps' | 'subtitle'> & { app: QuiboApp }): React.JSX.Element {
  const t = useTranslate()
  const { repoId, worktreeId } = app
  const label = (
    <>
      <FolderGit2 className="size-4 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1 truncate font-medium">{app.name}</span>
    </>
  )
  if (worktreeId) {
    return (
      <button type="button" onClick={() => onOpenWorkspace(worktreeId)} className={ROW}>
        {label}
        {app.liveSessions > 0 ? (
          <span className="text-xs text-status-success">
            {t('quibo.shell.sidebar.liveSessions', '{{count}} live', { count: app.liveSessions })}
          </span>
        ) : null}
        {app.waitingSessions ? <QuiboAgentWaitingBadge count={app.waitingSessions} /> : null}
        <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
      </button>
    )
  }
  const explanation = repoId
    ? t('quibo.shell.apps.noWorkspace', 'This app has no open workspace.')
    : computer.isAllMachines
      ? t('quibo.shell.apps.notOnAnyComputer', 'This app is not added to Quibo on any computer.')
      : computer.isLocal
        ? t(
            'quibo.shell.apps.notOnThisComputer',
            'This app is not added to Quibo on this computer.'
          )
        : t('quibo.shell.apps.notOnComputer', 'This app is not added to Quibo on {{computer}}.', {
            computer: formatComputerName(computer.label)
          })
  return (
    <Collapsible>
      <CollapsibleTrigger asChild>
        <button type="button" className={`group ${ROW}`}>
          {label}
          <span className="shrink-0 text-xs text-muted-foreground">
            {repoId
              ? t('quibo.shell.apps.noWorkspaceShort', 'No open workspace')
              : t('quibo.shell.apps.notAdded', 'Not added')}
          </span>
          <ChevronDown className="size-4 shrink-0 text-muted-foreground transition-transform group-data-[state=open]:rotate-180" />
        </button>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="flex flex-wrap items-center justify-between gap-3 px-3.5 pt-1 pb-3 pl-10.5 text-xs text-muted-foreground">
          <div className="min-w-0">
            <p>{explanation}</p>
            {app.location ? <p className="mt-0.5 font-mono break-all">{app.location}</p> : null}
          </div>
          {repoId ? (
            <Button size="xs" variant="outline" onClick={() => onNewWorkspace(repoId)}>
              {t('quibo.shell.apps.newWorkspace', 'New workspace')}
            </Button>
          ) : (
            <Button size="xs" variant="outline" onClick={onAddRepository}>
              {t('quibo.shell.apps.addRepository', 'Add repository')}
            </Button>
          )}
        </div>
      </CollapsibleContent>
    </Collapsible>
  )
}
