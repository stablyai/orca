import { DelayedLoadingStatus } from '@/components/ui/DelayedLoadingStatus'
import { useTranslate } from '@/i18n/use-translate'

export function SidebarLoadingStatus({
  section
}: {
  section: 'activity' | 'workspaces' | 'bots'
}): React.JSX.Element {
  const t = useTranslate()
  const label =
    section === 'activity'
      ? t('sidebar.loadingActivity', 'Loading activity…')
      : section === 'bots'
        ? t('sidebar.loadingBots', 'Loading bots…')
        : t('sidebar.startupWorktreeRefresh.loading', 'Loading workspaces…')
  return <DelayedLoadingStatus label={label} className="mx-3 mb-2 empty:mb-0" />
}
