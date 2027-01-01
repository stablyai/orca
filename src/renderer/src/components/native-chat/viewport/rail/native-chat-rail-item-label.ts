import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { nativeChatHarnessSwitchLabels } from '../../messages/notices/native-chat-switch-notice-text'
import type { NativeChatRailItem } from './native-chat-message-rail-items'

export function nativeChatRailPrompt(item: NativeChatRailItem, t: Translate): string {
  if (item.text.length > 0) {
    return item.text
  }
  return item.hasImages
    ? t('components.native-chat.railImageMessage', 'Image attachment')
    : t('components.native-chat.railEmptyMessage', 'Message')
}

export function nativeChatRailSwitchLabel(item: NativeChatRailItem, t: Translate) {
  if (!item.switches?.length) {
    return null
  }
  const changes = item.switches.map((row) => nativeChatHarnessSwitchLabels(row, t))
  return {
    text: changes.map(({ fromLabel, toLabel }) => `${fromLabel} → ${toLabel}`).join(' · '),
    label: changes.map((change) => change.label).join(' · ')
  }
}

export function nativeChatRailItemLabel(
  item: NativeChatRailItem,
  t: Translate = translate
): string {
  const change = nativeChatRailSwitchLabel(item, t)
  const prompt = nativeChatRailPrompt(item, t)
  return change ? `${change.label} · ${prompt}` : prompt
}
