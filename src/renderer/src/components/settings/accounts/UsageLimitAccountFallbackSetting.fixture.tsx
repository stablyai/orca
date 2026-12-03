import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { useAppStore } from '@/store'
import { UsageLimitAccountFallbackSetting } from './UsageLimitAccountFallbackSetting'
import { SettingsGroup } from '../section-layout/SettingsGroup'

function Fixture(): React.JSX.Element {
  const settings = useAppStore((state) => state.settings)
  if (!settings) {
    throw new Error('Fixture settings missing')
  }
  return (
    <SettingsGroup title="Codex">
      <UsageLimitAccountFallbackSetting
        provider="codex"
        owner={{ kind: 'local' }}
        settings={settings}
        available
        updateSettings={(updates) => useAppStore.getState().updateSettings(updates)}
        accounts={[
          { id: 'work', email: 'work@example.com', displayName: 'Công việc' },
          { id: 'personal', email: 'personal@example.com', displayName: 'Cá nhân' },
          { id: 'spare', email: 'a-long-email-address-for-another-account@example.com' }
        ]}
      />
    </SettingsGroup>
  )
}
export const priority = defineFixture({
  width: 680,
  store: {
    settings: {
      ...getDefaultSettings('/fixture'),
      nativeChatUsageLimitAccountFallback: {
        codex: ['work', 'personal'],
        claude: [],
        checkIntervalMinutes: 2
      }
    }
  },
  render: () => <Fixture />
})
export const narrow = defineFixture({ ...priority, width: 360 })
