import { useLayoutEffect } from 'react'
import { useMobilePageEscape } from '@/components/mobile/use-mobile-page-escape'
import { RailPage } from '@/components/rail-page/RailPage'
import { RailPageHeader } from '@/components/rail-page/RailPageHeader'
import { RetainedPluginPanels } from '@/components/right-sidebar/plugin-panels/RetainedPluginPanels'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import {
  usePluginPanels,
  usePluginPanelsStore
} from '@/store/plugins/catalog/plugin-contribution-catalog'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { closePluginPage, leaveMissingPluginPage } from './plugin-page-navigation'
import { isPluginPageGone } from './plugin-page-presence'

/** Orca's header over a plugin's page, which draws in the frame its panels use. */
export default function PluginPageSurface({
  tabKey
}: {
  /** The page to show, or null while another view is open. */
  tabKey: string | null
}): React.JSX.Element {
  const t = useTranslate()
  const panel = usePluginPanels().find((entry) => entry.tabKey === tabKey)
  const plugins = usePluginPanelsStore((state) => state.plugins)
  const fetchStatus = usePluginPanelsStore((state) => state.fetchStatus)
  const pluginSystemEnabled = useAppStoreKey(
    'settings',
    (settings) => settings === null || settings.pluginSystemEnabled === true
  )
  const gone =
    tabKey !== null && isPluginPageGone(tabKey, { pluginSystemEnabled, plugins, fetchStatus })
  // Why layout: the view before it paints instead of one empty frame.
  useLayoutEffect(() => {
    if (gone) {
      leaveMissingPluginPage()
    }
  }, [gone])
  useMobilePageEscape(tabKey === null ? null : closePluginPage)
  const title = panel?.title ?? ''
  return (
    <div
      inert={tabKey === null}
      data-plugin-page={tabKey ?? undefined}
      className={cn('min-h-0 min-w-0 flex-1 flex-col', tabKey === null ? 'hidden' : 'flex')}
    >
      <RailPage as="main" aria-label={title}>
        <RailPageHeader
          title={title}
          meta={panel && panel.pluginName !== title ? panel.pluginName : undefined}
          close={{
            label: t('auto.components.plugins.railPages.close', 'Close page'),
            tooltip: t('auto.components.skills.SkillsPage.closeTooltip', 'Close · Esc'),
            onClose: closePluginPage
          }}
        />
        <RetainedPluginPanels shownTabKey={gone ? null : tabKey} />
      </RailPage>
    </div>
  )
}
