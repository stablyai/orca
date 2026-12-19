import type { PickerOption } from '../components/sheets/PickerModal'
import type { Translate } from '../i18n/mobile-i18n'
import {
  NATIVE_CHAT_IDLE_STOP_MINUTE_CHOICES,
  NATIVE_CHAT_IDLE_STOP_NEVER
} from '../../../src/shared/native-chat/settings/native-chat-idle-stop'
import type { HostChatSwitchKey } from './host-chat-settings-model'

export function idleStopLabel(minutes: number, t: Translate): string {
  if (minutes === NATIVE_CHAT_IDLE_STOP_NEVER) {
    return t('settings.hostChatSettings.idleStopNever', 'Never')
  }
  if (minutes % 60 === 0) {
    const count = minutes / 60
    return count === 1
      ? t('settings.hostChatSettings.hours_one', '{{count}} hour', { count })
      : t('settings.hostChatSettings.hours_other', '{{count}} hours', { count })
  }
  return minutes === 1
    ? t('settings.hostChatSettings.minutes_one', '{{count}} minute', { count: minutes })
    : t('settings.hostChatSettings.minutes_other', '{{count}} minutes', { count: minutes })
}

export function idleStopOptions(current: number | undefined, t: Translate): PickerOption<string>[] {
  // Keep a value set on the computer selectable rather than showing no pick.
  const choices =
    current === undefined || NATIVE_CHAT_IDLE_STOP_MINUTE_CHOICES.includes(current)
      ? NATIVE_CHAT_IDLE_STOP_MINUTE_CHOICES
      : [current, ...NATIVE_CHAT_IDLE_STOP_MINUTE_CHOICES]
  return choices.map((minutes) => ({ value: String(minutes), label: idleStopLabel(minutes, t) }))
}

export function switchCopy(
  key: HostChatSwitchKey,
  t: Translate
): { title: string; footer: string } {
  switch (key) {
    case 'nativeChatAutoName':
      return {
        title: t('settings.hostChatSettings.autoNameTitle', 'Name chats automatically'),
        footer: t(
          'settings.hostChatSettings.autoNameFooter',
          'The chat’s agent names it from its first message.'
        )
      }
    case 'nativeChatAutoContinueAfterUsageLimit':
      return {
        title: t('settings.hostChatSettings.usageLimitTitle', 'Continue after a usage limit'),
        footer: t(
          'settings.hostChatSettings.usageLimitFooter',
          'When a usage limit resets, Orca tells the chat to continue where it left off.'
        )
      }
    case 'nativeChatIdleCompaction':
      return {
        title: t('settings.hostChatSettings.idleCompactionTitle', 'Compact idle Claude chats'),
        footer: t(
          'settings.hostChatSettings.idleCompactionFooter',
          'Compacts a large idle Claude chat before its prompt cache expires, so your next message uses less of your limit.'
        )
      }
  }
}
