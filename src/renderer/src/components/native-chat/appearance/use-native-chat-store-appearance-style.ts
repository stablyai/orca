import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { useState } from 'react'
import { useShallow, shallow } from '@/store/shallow'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import {
  selectNativeChatAppearanceSettings,
  useNativeChatAppearanceStyle
} from './native-chat-appearance-style'

type Appearance = ReturnType<typeof selectNativeChatAppearanceSettings>
const appearanceBySettings = new WeakMap<GlobalSettings, Map<number | null, Appearance>>()

// Share the projection across chat panes and the always-mounted visual theme publisher.
function readStoreAppearance(
  settings: GlobalSettings | null,
  windowNativeChatFontSize?: number | null
): Appearance {
  const fontSize = windowNativeChatFontSize ?? null
  if (!settings) {
    return selectNativeChatAppearanceSettings(null, fontSize)
  }
  let byFontSize = appearanceBySettings.get(settings)
  if (!byFontSize) {
    byFontSize = new Map()
    appearanceBySettings.set(settings, byFontSize)
  }
  const cached = byFontSize.get(fontSize)
  if (cached) {
    return cached
  }
  const appearance = selectNativeChatAppearanceSettings(settings, fontSize)
  byFontSize.set(fontSize, appearance)
  return appearance
}

export function useNativeChatStoreAppearanceStyle(
  measuredColumnWidthPx?: number | null,
  enabled = true
) {
  const live = useAppStoreFields(
    ['settings', 'nativeChatFontSize'],
    useShallow((state) =>
      enabled ? readStoreAppearance(state.settings, state.nativeChatFontSize) : null
    )
  )
  // Keep the last visible snapshot while hidden so hide/resume does not flip typography to defaults.
  const [retained, setRetained] = useState(live)
  const changed = live !== null && !shallow(live, retained)
  if (changed) {
    setRetained(live)
  }
  return useNativeChatAppearanceStyle(changed ? live : retained, measuredColumnWidthPx)
}
