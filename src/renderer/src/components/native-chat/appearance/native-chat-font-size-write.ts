import { dispatchZoomLevelChanged } from '@/app-shell/chrome/zoom-events'
import { isMainWindow } from '@/lib/workspace/ownership/window-ownership-client'
import {
  clampNativeChatFontSize,
  DEFAULT_NATIVE_CHAT_FONT_SIZE,
  resolveNativeChatAppearanceSettings
} from '#shared/native-chat/settings/native-chat-appearance-settings'
import { useAppStore } from '../../../store/index'
import {
  chatFontSizeForAction,
  nativeChatFontSizeToPercent,
  nativeChatOwnsFontZoom,
  type ChatFontSizeAction
} from './native-chat-font-size'
import { writeNativeChatAppearance } from './native-chat-appearance-write'

export function writeNativeChatFontSize(action: Exclude<ChatFontSizeAction, null>): Promise<void> {
  if (!isMainWindow()) {
    const state = useAppStore.getState()
    const appearance = state.settings?.nativeChatAppearance
    if (!nativeChatOwnsFontZoom(appearance)) {
      return Promise.resolve()
    }
    const current =
      state.nativeChatFontSize ?? resolveNativeChatAppearanceSettings(appearance).fontSize
    const next =
      action === 'reset'
        ? DEFAULT_NATIVE_CHAT_FONT_SIZE
        : clampNativeChatFontSize(current + (action === 'increase' ? 1 : -1))
    dispatchZoomLevelChanged('chat', nativeChatFontSizeToPercent(next))
    if (next === current && state.nativeChatFontSize === next) {
      return Promise.resolve()
    }
    state.setNativeChatFontSize(next)
    return window.api.ui.set({ nativeChatFontSize: next })
  }
  return writeNativeChatAppearance((appearance) => {
    const next = chatFontSizeForAction(appearance, action)
    if (nativeChatOwnsFontZoom(appearance)) {
      const { fontSize } = resolveNativeChatAppearanceSettings(next)
      dispatchZoomLevelChanged('chat', nativeChatFontSizeToPercent(fontSize))
    }
    return next
  })
}
