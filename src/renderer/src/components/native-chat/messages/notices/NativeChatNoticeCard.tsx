import { useId, useState } from 'react'
import {
  AlertCircle,
  AlertTriangle,
  ChevronDown,
  CircleCheck,
  Info,
  type LucideIcon
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { NativeChatNoticeTone } from '#shared/native-chat/transcript/notices/native-chat-notice'
import type { NativeChatDetailsParts } from '../diagnostics/NativeChatProviderDetails'
import { NativeChatMarkdown } from '../../markdown/NativeChatMarkdown'
import { nativeChatNoticeWords, type NativeChatNoticeWords } from './native-chat-notice-words'

const TONES: Record<NativeChatNoticeTone | 'success', { icon: LucideIcon; color: string }> = {
  notice: { icon: Info, color: 'text-chat-foreground-faint' },
  success: { icon: CircleCheck, color: 'text-status-success' },
  warning: { icon: AlertTriangle, color: 'text-chat-warning' },
  error: { icon: AlertCircle, color: 'text-destructive' }
}

/** A boxed transcript notice. Only the icon carries the tone. */
export function NativeChatNoticeCard({
  tone,
  words,
  action,
  recovery,
  details,
  linked = false,
  messageId
}: {
  tone: NativeChatNoticeTone | 'success'
  /** Plain text leads with its first sentence. */
  words: string | NativeChatNoticeWords
  /** The one short action, beside the words. */
  action?: React.ReactNode
  /** Ways around the problem, on their own line under the words. */
  recovery?: React.ReactNode
  /** The raw report, behind Details. */
  details?: NativeChatDetailsParts | null
  /** Words and report are the agent's own chat text, so their links work as they do there. */
  linked?: boolean
  messageId?: string
}): React.JSX.Element {
  const t = useTranslate()
  const locale = useIntlLocale()
  const panelId = useId()
  const [open, setOpen] = useState(false)
  const { icon: Icon, color } = TONES[tone]
  const { title, detail } = typeof words === 'string' ? nativeChatNoticeWords(words, locale) : words
  const toggle = details ? (
    <Button
      type="button"
      variant="ghost-muted"
      size="toolbar"
      aria-expanded={open}
      aria-controls={open ? panelId : undefined}
      className={cn('-mr-1 ml-auto', !action && !recovery && '@max-sm:-ml-2')}
      onClick={() => setOpen(!open)}
    >
      {t('components.native-chat.notices.details', 'Details')}
      {details.trail}
      <ChevronDown
        aria-hidden="true"
        className={cn(
          'size-3.5 transition-transform motion-reduce:transition-none',
          open && 'rotate-180'
        )}
      />
    </Button>
  ) : null
  return (
    <div
      data-native-chat-message-id={messageId}
      className="@container overflow-hidden rounded-xl border border-chat-code-border bg-chat-code-surface text-sm text-chat-foreground shadow-xs"
    >
      <div className="flex items-start gap-2.5 py-2.5 pr-3 pl-3.5">
        <Icon aria-hidden="true" className={cn('mt-1.5 size-4 shrink-0', color)} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            {/* A narrow card keeps Details beside words that fit on its line, else below them. */}
            <div className="min-w-0 flex-1 select-text whitespace-pre-wrap py-1 [overflow-wrap:anywhere] @max-sm:basis-auto">
              {title ? <p className="font-medium text-chat-foreground-strong">{title}</p> : null}
              {detail && linked ? (
                <NativeChatMarkdown
                  content={detail}
                  className={cn(title && 'mt-0.5 text-chat-foreground-faint')}
                />
              ) : detail ? (
                <p className={cn(title && 'mt-0.5 text-chat-foreground-faint')}>{detail}</p>
              ) : null}
            </div>
            {/* In a narrow chat an action drops below the words, with Details at the far end. */}
            <div
              className={cn(
                'flex shrink-0 items-center gap-1.5 empty:hidden',
                action && '@max-sm:w-full @max-sm:flex-row-reverse @max-sm:justify-end'
              )}
            >
              {recovery ? null : toggle}
              {action}
            </div>
          </div>
          {recovery ? (
            <div className="mt-1.5 mb-1 flex flex-wrap items-center gap-1.5">
              {recovery}
              {toggle}
            </div>
          ) : null}
        </div>
      </div>
      {details && open ? (
        <pre
          id={panelId}
          data-native-chat-code-content
          className="scrollbar-sleek max-h-64 overflow-auto whitespace-pre-wrap border-t border-chat-code-border py-3 pr-3.5 pl-10 font-mono text-chat-code text-chat-foreground-faint [overflow-wrap:anywhere]"
        >
          {linked ? <NativeChatMarkdown content={details.body} /> : details.body}
        </pre>
      ) : null}
    </div>
  )
}
