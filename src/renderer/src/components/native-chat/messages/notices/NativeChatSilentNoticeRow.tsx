import { Info } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { SilentChatNotice } from '../../../../../../shared/native-chat/transcript/notices/silent-chat-notice'
import { NativeChatMarkdown } from '../../markdown/NativeChatMarkdown'
import { NativeChatCodeBlock } from '../../markdown/code/NativeChatCodeBlock'

/** Display-only Markdown notice row; visual role never grants human authority. */
export function NativeChatSilentNoticeRow({
  notice,
  messageId
}: {
  notice: SilentChatNotice
  messageId?: string
}): React.JSX.Element {
  const t = useTranslate()
  const roleCaption =
    notice.role === 'user'
      ? t('components.native-chat.silentNotice.externalUser', 'External notice · User')
      : notice.role === 'bot'
        ? t('components.native-chat.silentNotice.externalBot', 'External notice · Bot')
        : t('components.native-chat.silentNotice.note', 'Notice')
  const badge = notice.label ? `${notice.label} · ${roleCaption}` : roleCaption
  const isUserVisual = notice.role === 'user'

  return (
    <div
      data-silent-notice-id={notice.id}
      data-silent-notice-role={notice.role}
      className={cn('flex w-full', isUserVisual ? 'justify-end' : 'justify-start')}
    >
      <div
        className={cn(
          'min-w-0 max-w-full rounded-md border border-border bg-muted/20 px-3 py-2.5 text-sm text-chat-foreground',
          isUserVisual ? 'max-w-[85%] bg-muted/30' : 'w-full'
        )}
      >
        <div className="mb-1 flex items-center gap-1.5 text-xs text-chat-foreground-faint">
          <Info aria-hidden className="size-3.5 shrink-0" />
          <span className="truncate">{badge}</span>
        </div>
        <NativeChatMarkdown
          rowKey={messageId === undefined ? undefined : `silent-notice:${messageId}`}
          content={notice.markdown}
          renderCodeBlock={NativeChatCodeBlock}
          className="text-sm text-chat-foreground"
        />
      </div>
    </div>
  )
}
