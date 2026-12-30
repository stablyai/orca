import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { PluginMotionPresetRegistration } from '../../../../../shared/plugins/artifacts/plugin-motion-preset-artifact'
import type { MotionPresetByTarget } from '../../../../../shared/motion/motion-settings-types'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { usePluginMotionPresetStore } from '@/store/plugins/appearance/plugin-motion-presets'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { PluginMotionPresetSetting } from './PluginMotionPresetSetting'

const PRESET_ID = 'plugin:local.magnetic-motion/magnetic-slide'

const REGISTRATION: PluginMotionPresetRegistration = {
  id: PRESET_ID,
  pluginKey: 'local.magnetic-motion',
  pluginName: 'Magnetic Motion',
  label: 'Magnetic slide',
  revision: 'fixture',
  targets: ['rightSidebar.activityBar', 'chat.rightSidebarSegments'],
  events: {
    switch: {
      kind: 'slide-magnetic',
      durationMs: 320,
      easing: 'out-cubic',
      stretch: { min: 1.05, max: 1.09, midOffset: 0.62, midScale: 0.96 }
    }
  }
}

function seed(
  entries: PluginMotionPresetRegistration[],
  selection: MotionPresetByTarget = {}
): void {
  usePluginMotionPresetStore.setState({ entries, loaded: true })
  useAppStore.setState((state) =>
    state.settings ? { settings: { ...state.settings, motionPresetByTarget: selection } } : {}
  )
}

function MotionSettingHarness(): React.JSX.Element | null {
  const settings = useAppStoreKey('settings')
  if (!settings) {
    return null
  }
  const updateSettings = (updates: Partial<GlobalSettings>): void => {
    useAppStore.setState((state) =>
      state.settings ? { settings: { ...state.settings, ...updates } } : {}
    )
  }
  return (
    <div
      className="w-[520px]"
      data-motion-selection={JSON.stringify(settings.motionPresetByTarget ?? {})}
    >
      <PluginMotionPresetSetting settings={settings} updateSettings={updateSettings} forceVisible />
    </div>
  )
}

export const motionSettingNoPresets = defineFixture({
  width: 560,
  render: () => <MotionSettingHarness />,
  setup: () => seed([], {})
})

export const motionSettingAvailable = defineFixture({
  width: 560,
  render: () => <MotionSettingHarness />,
  setup: () => seed([REGISTRATION], {})
})

export const motionSettingSelected = defineFixture({
  width: 560,
  render: () => <MotionSettingHarness />,
  setup: () =>
    seed([REGISTRATION], {
      'rightSidebar.activityBar': PRESET_ID,
      'chat.rightSidebarSegments': PRESET_ID
    })
})

export const motionSettingUnavailable = defineFixture({
  width: 560,
  render: () => <MotionSettingHarness />,
  setup: () =>
    seed([], {
      'rightSidebar.activityBar': 'plugin:local.removed/magnetic-slide'
    })
})
