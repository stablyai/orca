import { Suspense, useLayoutEffect, useState } from 'react'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { RecoverableRenderErrorBoundary } from '@/components/error-boundaries/RecoverableRenderErrorBoundary'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { usePluginViewCaptureStore } from '@/store/plugins/capture/plugin-view-capture'
import { appStoreActions } from '@/store/actions'
import { usePluginPanelsStore } from '@/store/plugins/catalog/plugin-contribution-catalog'
import { usePluginPageRoute } from '@/store/plugins/navigation/plugin-page-route'
import { useAppStoreKey } from '@/store/use-app-store-keys'

const PluginPageSurface = lazy(() => import('./PluginPageSurface'))

/** Tells the layout whether the page in the Plugins view keeps the workspace list beside it. */
function useWorkspaceListBesidePage(route: string | null): void {
  // null while the plugins load: what the last page chose still holds.
  const keeps = usePluginPanelsStore(({ plugins, fetchStatus }) =>
    route !== null && fetchStatus !== 'ready'
      ? null
      : plugins.some(({ panels }) => panels.some((p) => p.keepsWorkspaceList && p.tabKey === route))
  )
  // Why layout: the list changes in the frame that shows the page.
  useLayoutEffect(() => {
    if (keeps !== null) {
      appStoreActions.setPluginPageKeepsWorkspaceList(keeps)
    }
  }, [keeps])
}

/**
 * The open plugin page. Mounted beside the views, not inside the Plugins view, so a page that asked
 * to be kept (`whenHidden: "keep"`) survives a visit to a workspace, as a kept panel does.
 */
export function PluginPageHost(): React.JSX.Element | null {
  const t = useTranslate()
  const route = usePluginPageRoute((state) => state.tabKey)
  useWorkspaceListBesidePage(route)
  const pluginsViewOpen = useAppStoreKey('activeView', (view) => view === 'plugins')
  const shown = pluginsViewOpen ? route : null
  // `orca plugin shot --width` sizes the page for one capture.
  const captureWidth = usePluginViewCaptureStore((state) => state.panelWidth)
  const [opened, setOpened] = useState(shown !== null)
  if (shown !== null && !opened) {
    setOpened(true)
  }
  if (!opened) {
    return null
  }
  return (
    // Around the error boundary too, so a hidden page's error never shows beside a workspace.
    <div
      inert={shown === null}
      data-plugin-page={shown ?? undefined}
      className={cn('min-h-0 min-w-0 flex-1 flex-col', shown === null ? 'hidden' : 'flex')}
      style={captureWidth === null ? undefined : { flexShrink: 0, width: captureWidth }}
    >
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
    </div>
  )
}
