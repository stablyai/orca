import type React from 'react'
import { ChevronRight } from 'lucide-react'
import { SettingsGroup } from '@/components/settings/section-layout/SettingsGroup'
import { DelayedLoadingStatus } from '@/components/ui/DelayedLoadingStatus'
import { useTranslate } from '@/i18n/use-translate'
import type { QuiboOrgApps } from './quibo-org-apps'
import type { QuiboPipelineComputer } from './quibo-pipeline-computers'
import { QuiboOrgSecretsOnComputer } from './QuiboOrgSecretsOnComputer'

/** The organisation's own secrets on each computer that has it, then the way to each app's. */
export function QuiboOrgSecretsPage({
  orgName,
  computers,
  apps: { apps, loading, unread },
  onOpenApp
}: {
  orgName: string
  computers: readonly QuiboPipelineComputer[]
  apps: QuiboOrgApps
  onOpenApp: (appId: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      <p className="text-settings-detail text-muted-foreground">
        {t(
          'quibo.shell.orgPages.secretsIntro',
          'Shared by the apps of this organisation. New terminals and agents of an app receive them, unless the app has its own Development value.'
        )}
      </p>
      {computers.map((entry) => (
        <QuiboOrgSecretsOnComputer
          key={`${entry.computer.id}:${orgName}`}
          orgName={orgName}
          entry={entry}
        />
      ))}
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
        <SettingsGroup
          title={t('quibo.shell.secrets.appsTitle', 'App secrets')}
          description={t(
            'quibo.shell.secrets.appsDescription',
            'Each app also keeps its own, for Development, Staging and Production.'
          )}
        >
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
