import { AlertCircle, AlertTriangle, Info, type LucideIcon } from 'lucide-react'
import { useIntlLocale } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { NativeChatNoticeTone } from '../../../../../../shared/native-chat/transcript/notices/native-chat-notice'
import { nativeChatNoticeWords, type NativeChatNoticeWords } from './native-chat-notice-words'

const TONES: Record<NativeChatNoticeTone, { icon: LucideIcon; color: string }> = {
  notice: { icon: Info, color: 'text-chat-foreground-faint' },
  warning: { icon: AlertTriangle, color: 'text-chat-warning' },
  error: { icon: AlertCircle, color: 'text-destructive' }
}

/** A boxed transcript notice, on the quiet fill code blocks use. Only the icon carries the tone. */
export function NativeChatNoticeCard({
  tone,
  words,
  action,
  footer,
  messageId
}: {
  tone: NativeChatNoticeTone
  /** Plain text leads with its first sentence. */
  words: string | NativeChatNoticeWords
  action?: React.ReactNode
  /** Recovery controls and details, lined up under the words. */
  footer?: React.ReactNode
  messageId?: string
}): React.JSX.Element {
  const locale = useIntlLocale()
  const { icon: Icon, color } = TONES[tone]
  const { title, detail } = typeof words === 'string' ? nativeChatNoticeWords(words, locale) : words
  return (
    <div
      data-native-chat-message-id={messageId}
      className="flex items-start gap-2.5 rounded-lg border border-border bg-chat-code-surface px-3.5 py-3 text-sm text-chat-foreground"
    >
      <Icon aria-hidden="true" className={cn('mt-0.5 size-4 shrink-0', color)} />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2.5">
          <div className="min-w-0 flex-1 basis-48 select-text whitespace-pre-wrap [overflow-wrap:anywhere]">
            <p className={cn(detail && 'font-medium text-chat-foreground-strong')}>{title}</p>
            {detail ? <p className="mt-0.5 text-chat-foreground-faint">{detail}</p> : null}
          </div>
          {action}
        </div>
        {footer ? <div className="mt-2.5 space-y-2.5 empty:hidden">{footer}</div> : null}
      </div>
    </div>
  )
}
