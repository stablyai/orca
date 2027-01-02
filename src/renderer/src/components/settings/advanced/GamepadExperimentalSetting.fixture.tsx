import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { GamepadExperimentalSetting } from './GamepadExperimentalSetting'

export const on = defineFixture({
  width: 560,
  render: () => (
    <GamepadExperimentalSetting
      settings={{ ...getDefaultSettings('/home/test'), experimentalGamepad: true }}
      updateSettings={() => {}}
    />
  )
})
