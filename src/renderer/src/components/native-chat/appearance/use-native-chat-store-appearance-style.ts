import { useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { shallow } from 'zustand/shallow'
import { useAppStore } from '../../../store/index'
import {
  selectNativeChatAppearanceSettings,
  useNativeChatAppearanceStyle
} from './native-chat-appearance-style'

export function useNativeChatStoreAppearanceStyle(
  measuredColumnWidthPx?: number | null,
  enabled = true
) {
  const live = useAppStore(
    useShallow((state) =>
      enabled ? selectNativeChatAppearanceSettings(state.settings, state.nativeChatFontSize) : null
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
