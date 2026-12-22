import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { SidebarSectionsSetting } from './SidebarSectionsSetting'

const settings = { ...getDefaultSettings('/home/fixture'), botsEnabled: true }

const shot = (width: number) =>
  defineFixture({
    width,
    store: { settings },
    render: () => (
      <SettingsGroup>
        <SidebarSectionsSetting settings={settings} updateSettings={() => {}} forceVisible />
      </SettingsGroup>
    )
  })

export const wide = shot(640)
export const narrow = shot(280)
