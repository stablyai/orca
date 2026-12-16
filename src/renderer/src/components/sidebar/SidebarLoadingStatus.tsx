import { useEffect, useState } from 'react'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { useTranslate } from '@/i18n/use-translate'

export function SidebarLoadingStatus({
  section
}: {
  section: 'activity' | 'workspaces' | 'bots'
}): React.JSX.Element | null {
  const t = useTranslate()
  const [visible, setVisible] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setVisible(true), 200)
    return () => clearTimeout(timer)
  }, [])

  if (!visible) {
    return null
  }

  const label =
    section === 'activity'
      ? t('sidebar.loadingActivity', 'Loading activity…')
      : section === 'bots'
        ? t('sidebar.loadingBots', 'Loading bots…')
        : t('sidebar.startupWorktreeRefresh.loading', 'Loading workspaces…')
  return (
    <div
      role="status"
      className="mx-3 mb-2 flex shrink-0 items-center gap-2 text-xs text-muted-foreground"
    >
      <LoadingSpinner className="size-4 shrink-0" />
      <span>{label}</span>
    </div>
  )
}
