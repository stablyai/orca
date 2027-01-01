import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { BunAotRuntimeSettingRow } from '@/components/settings/advanced/BunAotRuntimeSettingRow'
import type { UpdateSettings } from '@/components/settings/advanced/use-bun-aot-runtime-actions'
import { useBunAotRuntimeSession } from '@/components/settings/advanced/use-bun-aot-runtime-session'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { matchesSettingsSearch } from '../search/settings-search'
import { getExperimentalSearchEntry } from './experimental-search'

export function BunAotRuntimeExperimentalSetting({
  settings,
  updateSettings
}: {
  settings: GlobalSettings
  updateSettings: UpdateSettings
}): React.JSX.Element | null {
  const searchQuery = useAppStoreKey('settingsSearchQuery')
  const runtimeApi = window.api?.app?.bunAotRuntime
  const session = useBunAotRuntimeSession(runtimeApi)
  const { status } = session

  if (!runtimeApi || status?.supported === false) {
    return null
  }

  const searchEntry = getExperimentalSearchEntry().bunAotRuntime
  if (!matchesSettingsSearch(searchQuery, [searchEntry])) {
    return null
  }

  return (
    <BunAotRuntimeSettingRow
      runtimeApi={runtimeApi}
      session={session}
      activeInSession={status?.activeInSession ?? runtimeApi.activeInSession === true}
      keywords={searchEntry.keywords}
      settings={settings}
      updateSettings={updateSettings}
    />
  )
}
