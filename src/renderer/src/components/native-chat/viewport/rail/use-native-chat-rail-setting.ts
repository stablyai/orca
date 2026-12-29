import { useAppStoreKey } from '@/store/use-app-store-keys'
import { resolveNativeChatAppearanceSettings } from '#shared/native-chat/settings/native-chat-appearance-settings'

type RailSettings = Pick<
  ReturnType<typeof resolveNativeChatAppearanceSettings>,
  'railStyle' | 'railMotion'
>

export function useNativeChatRailSetting<Key extends keyof RailSettings>(
  key: Key
): RailSettings[Key] {
  return useAppStoreKey(
    'settings',
    (settings) => resolveNativeChatAppearanceSettings(settings?.nativeChatAppearance)[key]
  )
}
