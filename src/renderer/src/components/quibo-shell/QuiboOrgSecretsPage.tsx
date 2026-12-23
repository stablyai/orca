import type React from 'react'
import { ChevronRight } from 'lucide-react'
import { SettingsGroup } from '@/components/settings/section-layout/SettingsGroup'
import { DelayedLoadingStatus } from '@/components/ui/DelayedLoadingStatus'
import { useTranslate } from '@/i18n/use-translate'
import type { QuiboOrgApps } from './quibo-org-apps'

/** Secrets belong to an app's repository, so this only leads to each app's own page. */
export function QuiboOrgSecretsPage({
  apps: { apps, loading, unread },
  onOpenApp
}: {
  apps: QuiboOrgApps
  onOpenApp: (appId: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      <p className="text-settings-detail text-muted-foreground">
        {t(
          'quibo.shell.orgPages.secretsIntro',
          'Each app keeps its own secrets. Open an app to see or change them. Quibo has no secrets that apply to the whole organisation.'
        )}
      </p>
      {unread.length > 0 ? (
        <p
          role="status"
          className="rounded-md border border-status-warning-border bg-status-warning-background px-3 py-2 text-xs"
        >
          {t(
            'quibo.shell.apps.unread',
            'Apps may be missing or out of date. Could not read the list from: {{computers}}.',
            { computers: unread.join(', ') }
          )}
        </p>
      ) : null}
      {apps.length > 0 ? (
        <SettingsGroup>
          <ul>
            {apps.map(({ id, name, location, repo }) => (
              <li key={id} data-settings-row="">
                <button
                  type="button"
                  data-testid="quibo-org-app-secrets"
                  onClick={() => onOpenApp(id)}
                  className="flex w-full items-center gap-4 rounded-md py-3 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-medium wrap-anywhere">{name}</span>
                    {location ? (
                      <span className="block font-mono text-xs break-all text-muted-foreground">
                        {location}
                      </span>
                    ) : null}
                  </span>
                  {repo ? null : (
                    <span className="shrink-0 text-xs text-muted-foreground">
                      {t('quibo.shell.apps.notAdded', 'Not added')}
                    </span>
                  )}
                  <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                </button>
              </li>
            ))}
          </ul>
        </SettingsGroup>
      ) : loading ? (
        <DelayedLoadingStatus label={t('quibo.shell.apps.loading', 'Loading apps…')} />
      ) : unread.length === 0 ? (
        <p role="status" className="text-settings-detail text-muted-foreground">
          {t('quibo.shell.orgPages.noApps', 'This organisation has no apps yet.')}
        </p>
      ) : null}
    </>
  )
}
