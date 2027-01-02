import { hasPinnedWebsite, isWebsitePageKey } from '#shared/browser/pinned-websites'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { PluginsSettingsSection } from './list/PluginsSettingsSection'
import { PluginPage } from './pages/PluginPage'
import { useOpenPluginPage } from './pages/plugin-pages'
import { appStoreActions } from '@/store/actions'

/** An open plugin page, else the app rail's Plugins page: Settings > Plugins' content in the rail-page frame. */
export default function PluginsPage(): React.JSX.Element | null {
  const settings = useAppStoreKey('settings')
  const updateSettingsOrThrow = appStoreActions.updateSettingsOrThrow
  const closePluginsPage = appStoreActions.closePluginsPage
  const openPage = useOpenPluginPage()
  if (!settings) {
    return null
  }
  // PinnedWebsitesHost shows it, over this page.
  if (openPage && isWebsitePageKey(openPage.tabKey)) {
    if (hasPinnedWebsite(settings, openPage.tabKey)) {
      return null
    }
  } else if (openPage && settings.pluginSystemEnabled) {
    return <PluginPage page={openPage} />
  }
  return (
    <PluginsSettingsSection
      mounted
      settings={settings}
      updateSettings={updateSettingsOrThrow}
      railPage={{ onClose: closePluginsPage }}
    />
  )
}
