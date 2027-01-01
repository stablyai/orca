import { useAppStoreKey } from '@/store/use-app-store-keys'
import { PluginsSettingsSection } from './list/PluginsSettingsSection'
import { useAppStore } from '@/store/index'
import { selectOpenPluginPage } from '@/store/slices/ui/workspace-navigation-history'
import { PluginPage } from './pages/PluginPage'
import { appStoreActions } from '@/store/actions'

/** An open plugin page, else the app rail's Plugins page: Settings > Plugins' content in the rail-page frame. */
export default function PluginsPage(): React.JSX.Element | null {
  const settings = useAppStoreKey('settings')
  const updateSettingsOrThrow = appStoreActions.updateSettingsOrThrow
  const closePluginsPage = appStoreActions.closePluginsPage
  const openPage = useAppStore(selectOpenPluginPage)
  if (!settings) {
    return null
  }
  if (openPage && settings.pluginSystemEnabled) {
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
