import { createPluginContentListStore } from '../catalog/plugin-content-list-store'
import {
  isPluginMotionPresetRegistration,
  type PluginMotionPresetRegistration
} from '../../../../../shared/plugins/artifacts/plugin-motion-preset-artifact'

const motionPresets = createPluginContentListStore<PluginMotionPresetRegistration>({
  kind: 'motion presets',
  list: (api) => api.listMotionPresets,
  isEntry: isPluginMotionPresetRegistration
})

export const usePluginMotionPresetStore = motionPresets.useStore
export const usePluginMotionPresets = motionPresets.useEntries
