import type { NativeChatPromptSuggestionSettingsSlice } from '../../../shared/native-chat/settings/native-chat-appearance-settings'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'

/**
 * The settings slices RuntimeStore.getSettings adds to its listed fields: native chat's prompt
 * suggestions, plus the server's own Settings > Perforce (p4 path, client, defaults for clients).
 */
export type RuntimeStoreSettingsSlices = NativeChatPromptSuggestionSettingsSlice &
  Partial<Pick<GlobalSettings, 'perforce'>>
