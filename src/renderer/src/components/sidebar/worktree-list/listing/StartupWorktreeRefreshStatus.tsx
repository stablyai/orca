import { useEffect, useState } from 'react'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'

export function StartupWorktreeRefreshStatus(): React.JSX.Element | null {
  const t = useTranslate()
  const completed = useAppStoreKey('startupWorktreeRefreshCompleted')
  const [visible, setVisible] = useState(false)

  useEffect(() => {
    if (completed) {
      return
    }
    const timer = setTimeout(() => setVisible(true), 200)
    return () => clearTimeout(timer)
  }, [completed])

  if (completed || !visible) {
    return null
  }

  return (
    <div
      role="status"
      className="mx-3 mb-2 flex shrink-0 items-center gap-2 text-xs text-muted-foreground"
    >
      <LoadingSpinner className="size-4 shrink-0" />
      <span>{t('sidebar.startupWorktreeRefresh.loading', 'Loading workspaces…')}</span>
    </div>
  )
}
