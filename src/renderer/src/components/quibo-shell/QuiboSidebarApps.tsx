import type React from 'react'
import { FolderGit2 } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { QuiboSidebarBlock, QuiboSidebarGap, QuiboSidebarRow } from './QuiboSidebarBlock'
import type { QuiboOrgApps } from './quibo-org-apps'

/** The organisation's apps, each opening its page in Apps. */
export function QuiboSidebarApps({
  apps: { apps, loading, unread },
  openAppId,
  onOpenApp,
  onOpenApps
}: {
  apps: QuiboOrgApps
  openAppId: string | null
  onOpenApp: (id: string) => void
  onOpenApps: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <QuiboSidebarBlock testId="quibo-sidebar-apps" title={t('quibo.shell.nav.apps', 'Apps')}>
      {apps.map(({ id, name }) => (
        <QuiboSidebarRow
          key={id}
          data-testid="quibo-sidebar-app"
          current={id === openAppId}
          title={name}
          onClick={() => onOpenApp(id)}
        >
          <FolderGit2 className="size-3.5 shrink-0" />
          <span className="min-w-0 flex-1 truncate">{name}</span>
        </QuiboSidebarRow>
      ))}
      {unread.length > 0 ? (
        <QuiboSidebarGap
          warning
          label={t('quibo.shell.sidebar.appsUnread', 'Some apps could not be read')}
          onOpen={onOpenApps}
        />
      ) : loading ? (
        <QuiboSidebarGap
          label={t('quibo.shell.apps.loading', 'Loading apps…')}
          onOpen={onOpenApps}
        />
      ) : apps.length === 0 ? (
        <p className="px-2.5 py-1 text-xs text-muted-foreground">
          {t('quibo.shell.sidebar.noRepositories', 'No repositories linked yet')}
        </p>
      ) : null}
    </QuiboSidebarBlock>
  )
}
