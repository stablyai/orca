import type { RuntimeStore } from '../../construction/runtime-store-contract'
import {
  buildRuntimeClientSettingsPatch,
  type RuntimeClientSettingsUpdate
} from './runtime-client-settings-shape'

export async function applyRuntimeClientSettingsUpdate(
  store: Pick<RuntimeStore, 'getSettings' | 'updateSettings' | 'updateSettingsAndFlush'>,
  updates: RuntimeClientSettingsUpdate
) {
  if (!store.updateSettings) {
    throw new Error('runtime_unavailable')
  }
  let beforeSettings = store.getSettings()
  if (updates.mobilePushMode !== undefined) {
    if (!store.updateSettingsAndFlush) {
      throw new Error('runtime_unavailable')
    }
    await store.updateSettingsAndFlush(
      (current) => {
        beforeSettings = current
        return buildRuntimeClientSettingsPatch(current, updates, process.platform)
      },
      { notifyListeners: true }
    )
  } else {
    store.updateSettings(
      buildRuntimeClientSettingsPatch(beforeSettings, updates, process.platform),
      {
        notifyListeners: true
      }
    )
  }
  return { beforeSettings, settings: store.getSettings() }
}
