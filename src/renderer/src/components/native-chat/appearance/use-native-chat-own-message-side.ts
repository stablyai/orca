import {
  resolveNativeChatAppearanceSettings,
  type NativeChatOwnMessageSide
} from '#shared/native-chat/settings/native-chat-appearance-settings'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { useAppStoreKey } from '@/store/use-app-store-keys'

const selectSide = (settings: GlobalSettings | null): NativeChatOwnMessageSide =>
  resolveNativeChatAppearanceSettings(settings?.nativeChatAppearance).ownMessageSide

/** For a chat root's `data-native-chat-own-messages`, which its message rows line up by. */
export function useNativeChatOwnMessageSide(): NativeChatOwnMessageSide {
  return useAppStoreKey('settings', selectSide)
}
