import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { shallow } from 'zustand/shallow'
import { useAppStore } from '../../../store/index'
import {
  selectNativeChatAppearanceSettings,
  useNativeChatAppearanceStyle
} from './native-chat-appearance-style'

type Appearance = ReturnType<typeof selectNativeChatAppearanceSettings>
const appearanceBySettings = new WeakMap<GlobalSettings, Appearance>()

// Share the projection across chat panes and the always-mounted visual theme publisher.
function readStoreAppearance(settings: GlobalSettings | null): Appearance {
  if (!settings) {
    return selectNativeChatAppearanceSettings(null)
  }
  const cached = appearanceBySettings.get(settings)
  if (cached) {
    return cached
  }
  const appearance = selectNativeChatAppearanceSettings(settings)
  appearanceBySettings.set(settings, appearance)
  return appearance
}

export function useNativeChatStoreAppearanceStyle(
  measuredColumnWidthPx?: number | null,
  enabled = true
) {
  const live = useAppStore(
    useShallow((state) => (enabled ? readStoreAppearance(state.settings) : null))
  )
  // Keep the last visible snapshot while hidden so hide/resume does not flip typography to defaults.
  const [retained, setRetained] = useState(live)
  const changed = live !== null && !shallow(live, retained)
  if (changed) {
    setRetained(live)
  }
  return useNativeChatAppearanceStyle(changed ? live : retained, measuredColumnWidthPx)
}
