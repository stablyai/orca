import { useEffect } from 'react'
import { useMobilePageEscape } from '@/components/mobile/use-mobile-page-escape'
import { RailPage } from '@/components/rail-page/RailPage'
import { RailPageHeader, RailPageMoreMenu } from '@/components/rail-page/RailPageHeader'
import PluginPanel from '@/components/right-sidebar/plugin-panels/PluginPanel'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { usePluginListDerived } from '@/store/plugins/catalog/plugin-contribution-catalog'
import { usePluginViewCaptureStore } from '@/store/plugins/capture/plugin-view-capture'
import type { WorktreeNavHistoryPluginPageEntry } from '@/store/slices/ui/workspace-navigation-history'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { collectPluginPages, isPluginPageHidden, setPluginPageHidden } from './plugin-pages'

/** One plugin's full-width page: Orca's page header over the panel's own isolated frame. */
export function PluginPage({
  page
}: {
  page: WorktreeNavHistoryPluginPageEntry
}): React.JSX.Element {
  const t = useTranslate()
  const { tabKey } = page
  // The visit keeps the names it opened with; a reload can rename the panel.
  const live = usePluginListDerived(collectPluginPages).find((entry) => entry.tabKey === tabKey)
  const { title, pluginName } = live ?? page
  const hidden = useAppStoreKey('activityBarHidden', (ids) => isPluginPageHidden(ids, tabKey))
  const captureWidth = usePluginViewCaptureStore((s) => s.panelWidth)
  const { closePluginsPage, openPluginsPage } = appStoreActions
  useMobilePageEscape(closePluginsPage)
  useEffect(() => {
    // Back and Forward keep focus while their arrow still works; every other way in moves it to the page.
    if (!document.activeElement?.matches('.sidebar-toggle:enabled')) {
      document.querySelector<HTMLElement>('[data-plugin-page-title]')?.focus()
    }
  }, [tabKey])
  return (
    <RailPage as="main" aria-label={title}>
      <RailPageHeader
        title={title}
        headingProps={{ tabIndex: -1, 'data-plugin-page-title': '' }}
        meta={pluginName}
        close={{
          label: t('auto.components.plugins.PluginsPage.close', 'Close plugins'),
          // No "Esc": a page with its own HTML keeps that key while it has focus.
          tooltip: t('common.close', 'Close'),
          onClose: closePluginsPage
        }}
        actions={
          <RailPageMoreMenu>
            <DropdownMenuItem onSelect={() => setPluginPageHidden(tabKey, !hidden)}>
              {hidden
                ? t('activityBar.show', 'Show {{name}}', { name: title })
                : t('activityBar.hide', 'Hide')}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => openPluginsPage()}>
              {t('auto.components.settings.PluginsSettingsSection.title', 'Plugins')}
            </DropdownMenuItem>
          </RailPageMoreMenu>
        }
      />
      <div
        className="flex min-h-0 flex-1 flex-col overflow-hidden"
        // `orca plugin shot` captures this rect for full-page plugins too.
        data-plugin-panel-surface={tabKey}
        style={captureWidth === null ? undefined : { width: captureWidth, maxWidth: '100%' }}
      >
        <PluginPanel key={tabKey} tabKey={tabKey} page />
      </div>
    </RailPage>
  )
}
