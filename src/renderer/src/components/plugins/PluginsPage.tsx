import { useAppStoreKey } from '@/store/use-app-store-keys'
import { PluginsSettingsSection } from './list/PluginsSettingsSection'
import { appStoreActions } from '@/store/actions'

/** The app rail's Plugins page: Settings > Plugins' content in the rail-page frame. */
export default function PluginsPage(): React.JSX.Element | null {
  const settings = useAppStoreKey('settings')
  const updateSettingsOrThrow = appStoreActions.updateSettingsOrThrow
  const closePluginsPage = appStoreActions.closePluginsPage
  if (!settings) {
    return null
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
