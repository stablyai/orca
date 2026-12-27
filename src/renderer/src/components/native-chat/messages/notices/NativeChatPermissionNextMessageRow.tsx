import { Info } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import type { NativeChatNoticeLook } from '../../../../../../shared/native-chat/transcript/notices/native-chat-notice'
import { nativeChatSwitchNoticeText } from './native-chat-switch-notice-text'

export function NativeChatPermissionNextMessageRow({
  look
}: {
  look: Extract<NativeChatNoticeLook, { kind: 'permission-next-message' }>
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="rounded-md border border-border bg-muted/20 p-3 text-sm text-chat-foreground-faint">
      <div className="flex items-start gap-2">
        <Info aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
        <p className="min-w-0 flex-1 whitespace-pre-wrap break-words">
          {nativeChatSwitchNoticeText(look, t)}
        </p>
      </div>
    </div>
  )
}
