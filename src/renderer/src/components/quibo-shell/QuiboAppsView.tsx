import type React from 'react'
import { ChevronRight, FolderGit2 } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import type { QuiboProjectSummary } from '../../../../shared/quibo/control-room-types'
import { QuiboAgentWaitingBadge } from './QuiboAgentWaitingBadge'

export type QuiboApp = QuiboProjectSummary & { waitingSessions?: number }

type QuiboAppsViewProps = {
  apps: readonly QuiboApp[]
  /** The organisation and computer the list is for. */
  subtitle: string
  onOpenApp: (id: string) => void
}

/** The organisation's repositories; opening one shows its agent sessions. */
export function QuiboAppsView({
  apps,
  subtitle,
  onOpenApp
}: QuiboAppsViewProps): React.JSX.Element {
  const t = useTranslate()
  return (
    <div
      data-testid="quibo-apps-view"
      className="min-h-0 flex-1 overflow-y-auto bg-background p-5 text-foreground scrollbar-sleek"
    >
      <h1 className="text-lg font-semibold">{t('quibo.shell.nav.apps', 'Apps')}</h1>
      <p className="mt-0.5 text-xs text-muted-foreground">{subtitle}</p>
      {apps.length === 0 ? (
        <p className="mt-5 text-sm text-muted-foreground">
          {t('quibo.shell.sidebar.noRepositories', 'No repositories linked yet')}
        </p>
      ) : (
        <ul className="mt-4 divide-y divide-border overflow-hidden rounded-lg border border-border bg-card">
          {apps.map((app) => (
            <li key={app.id}>
              <button
                type="button"
                onClick={() => onOpenApp(app.id)}
                className="flex w-full items-center gap-3 px-3.5 py-2.5 text-left text-sm outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
              >
                <FolderGit2 className="size-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate font-medium">{app.name}</span>
                {app.liveSessions > 0 ? (
                  <span className="text-xs text-status-success">
                    {t('quibo.shell.sidebar.liveSessions', '{{count}} live', {
                      count: app.liveSessions
                    })}
                  </span>
                ) : null}
                {app.waitingSessions ? (
                  <QuiboAgentWaitingBadge count={app.waitingSessions} />
                ) : null}
                <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
