import { Suspense, useState } from 'react'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { RecoverableRenderErrorBoundary } from '@/components/error-boundaries/RecoverableRenderErrorBoundary'
import { useTranslate } from '@/i18n/use-translate'
import { usePluginPageRoute } from '@/store/plugins/navigation/plugin-page-route'
import { useAppStoreKey } from '@/store/use-app-store-keys'

const PluginPageSurface = lazy(() => import('./PluginPageSurface'))

/**
 * The open plugin page. Mounted beside the views, not inside the Plugins view, so a page that asked
 * to be kept (`whenHidden: "keep"`) survives a visit to a workspace, as a kept panel does.
 */
export function PluginPageHost(): React.JSX.Element | null {
  const t = useTranslate()
  const route = usePluginPageRoute((state) => state.tabKey)
  const pluginsViewOpen = useAppStoreKey('activeView', (view) => view === 'plugins')
  const shown = pluginsViewOpen ? route : null
  const [opened, setOpened] = useState(shown !== null)
  if (shown !== null && !opened) {
    setOpened(true)
  }
  if (!opened) {
    return null
  }
  return (
    <Suspense fallback={null}>
      <RecoverableRenderErrorBoundary
        boundaryId="page.plugin-page"
        surface="page"
        resetKey={shown ?? ''}
        title={t('auto.App.b7a714db1e', 'This page hit an error.')}
        description={t(
          'auto.App.03a14f6b5b',
          'Retry the page or navigate to another Orca surface.'
        )}
      >
        <PluginPageSurface tabKey={shown} />
      </RecoverableRenderErrorBoundary>
    </Suspense>
  )
}
