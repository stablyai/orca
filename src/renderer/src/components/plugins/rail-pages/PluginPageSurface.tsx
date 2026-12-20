import { useLayoutEffect } from 'react'
import { useMobilePageEscape } from '@/components/mobile/use-mobile-page-escape'
import { RailPage } from '@/components/rail-page/RailPage'
import { RailPageHeader } from '@/components/rail-page/RailPageHeader'
import { RetainedPluginPanels } from '@/components/right-sidebar/plugin-panels/RetainedPluginPanels'
import { useTranslate } from '@/i18n/use-translate'
import {
  usePluginPanels,
  usePluginPanelsStore
} from '@/store/plugins/catalog/plugin-contribution-catalog'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { closePluginPage, leaveMissingPluginPage } from './plugin-page-navigation'
import { isOrcaRailName } from './orca-rail-names'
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
  // In the heading, since the muted text beside it is hidden in a narrow window.
  const heading =
    panel && [title, panel.pluginName].every((name) => isOrcaRailName(name, t))
      ? `${title} (${panel.pluginKey})`
      : title
  // Without naming Esc: a press inside the page stays in the page.
  const closeLabel = t('auto.components.plugins.railPages.close', 'Close page')
  return (
    <RailPage as="main" aria-label={heading}>
      <RailPageHeader
        title={heading}
        meta={panel && panel.pluginName !== title ? panel.pluginName : undefined}
        close={{ label: closeLabel, tooltip: closeLabel, onClose: closePluginPage }}
      />
      <RetainedPluginPanels shownTabKey={gone ? null : tabKey} />
    </RailPage>
  )
}
