import { NATIVE_CHAT_A2UI_FENCE_LANG } from '../../../../../src/shared/native-chat/a2ui/native-chat-a2ui-fence'

/** True when a fenced code block language should render as an A2UI surface. */
export function isMobileA2uiLanguage(language?: string): boolean {
  return language?.trim().toLowerCase() === NATIVE_CHAT_A2UI_FENCE_LANG
}
