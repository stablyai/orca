import { defineFixture } from '../../../component-fixtures/component-fixture'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { LOCAL_SETTINGS_HOST_SCOPE } from '@/runtime/hosts/selection/settings-host-scope'
import { ChatNamingSetting } from './ChatNamingSetting'
import { appStoreActions } from '@/store/actions'

function ChatNamingPreview(): React.JSX.Element | null {
  const settings = useAppStoreKey('settings')
  const updateSettings = appStoreActions.updateSettings
  return settings ? (
    <ChatNamingSetting
      settings={settings}
      updateSettings={updateSettings}
      writeSourceControlAiSettings={async () => {}}
      hostScope={LOCAL_SETTINGS_HOST_SCOPE}
      forceVisible
    />
  ) : null
}

const withSettings = (settings: Partial<GlobalSettings>) => ({
  settings: { ...getDefaultSettings('/home/fixture'), ...settings }
})

export const off = defineFixture({ width: 720, render: () => <ChatNamingPreview /> })
export const on = defineFixture({
  width: 720,
  store: withSettings({ antigravityChatNaming: true }),
  render: () => <ChatNamingPreview />
})
export const apiKey = defineFixture({
  width: 390,
  store: withSettings({ antigravityChatAuth: { method: 'gemini-api-key' } }),
  render: () => <ChatNamingPreview />
})
