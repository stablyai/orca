import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { AppearanceWindowSidebarSection } from './AppearanceWindowSidebarSection'

const settings = { ...getDefaultSettings('/home/fixture'), botsEnabled: true }

const shot = (width: number) =>
  defineFixture({
    width,
    store: { settings },
    render: () => (
      <SettingsGroup title="Window & sidebar">
        <AppearanceWindowSidebarSection settings={settings} updateSettings={() => {}} />
      </SettingsGroup>
    )
  })

export const wide = shot(720)
export const narrow = shot(280)
