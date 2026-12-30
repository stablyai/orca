import { useTranslate } from '@/i18n/use-translate'
import type { NativeChatNoticeLook } from '../../../../../../shared/native-chat/transcript/notices/native-chat-notice'
import { nativeChatSwitchNoticeText } from './native-chat-switch-notice-text'
import { NativeChatNoticeCard } from './NativeChatNoticeCard'

export function NativeChatPermissionNextMessageRow({
  look
}: {
  look: Extract<NativeChatNoticeLook, { kind: 'permission-next-message' }>
}): React.JSX.Element {
  const t = useTranslate()
  return <NativeChatNoticeCard tone="notice" words={nativeChatSwitchNoticeText(look, t)} />
}
