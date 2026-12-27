import { ChevronRight, GitFork, History, ReceiptText } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  homeRotationReceiptLabels,
  PREVIOUS_HOME_LABEL
} from '#shared/agent-session/journal/previous-home-note'
import { useContext } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { NativeChatForkedFromContext } from '../actions/native-chat-fork-context'
import { ForkMarkedName } from '../../fork/ForkMarkedName'
import {
  NATIVE_CHAT_NOTICE_COPY,
  type NativeChatNoticeLook
} from '#shared/native-chat/transcript/notices/native-chat-notice'

/** The rule after a fork's inherited history: a pill that opens the source while it can be opened,
 *  plain words otherwise (source unknown to its host, or the pane cannot open chats now). */
export function NativeChatForkedFromRow({
  look
}: {
  look: Extract<NativeChatNoticeLook, { kind: 'forked-from' | 'previous-home' }>
}): React.JSX.Element {
  const t = useTranslate()
  const openForkSource = useContext(NativeChatForkedFromContext)
  const previous = look.kind === 'previous-home'
  const Icon = previous ? History : GitFork
  const label = previous
    ? t('bots.homeRotation.previous', PREVIOUS_HOME_LABEL)
    : t('components.native-chat.notices.forkedFrom', NATIVE_CHAT_NOTICE_COPY.forkedFrom)
  if (previous && look.receipt) {
    const [title, ...details] = homeRotationReceiptLabels(look.receipt, t)
    return (
      <div className="flex items-center gap-3 py-2 text-xs text-chat-foreground-faint">
        <span aria-hidden className="h-px flex-1 bg-border" />
        <div className="min-w-0 rounded-xl border border-border px-3 py-2 tabular-nums">
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
            <span className="inline-flex items-center gap-1.5 font-medium text-chat-foreground-strong">
              <ReceiptText aria-hidden className="size-3.5 shrink-0" />
              {title}
            </span>
            {openForkSource ? (
              <Button
                type="button"
                variant="ghost-inset"
                size="xs"
                className="h-auto min-h-6 max-w-full whitespace-normal"
                onClick={() => openForkSource(look.sourceSessionId)}
              >
                {label}
                <ChevronRight aria-hidden className="size-3 rtl:rotate-180" />
              </Button>
            ) : (
              <span>{label}</span>
            )}
          </div>
          {details.length > 0 && (
            <div className="mt-1.5 flex flex-wrap justify-between gap-x-4 gap-y-1 border-t border-dashed border-border pt-1.5">
              {details.map((detail) => (
                <span key={detail}>{detail}</span>
              ))}
            </div>
          )}
        </div>
        <span aria-hidden className="h-px flex-1 bg-border" />
      </div>
    )
  }
  const name = previous ? null : look.sourceForked ? (
    <ForkMarkedName name={look.sourceName} />
  ) : (
    <bdi>{look.sourceName}</bdi>
  )
  const divider = (
    // Plain text with decorative rules: a separator role would hide the source button from screen readers.
    <div className="flex items-center gap-3 py-2 text-xs text-chat-foreground-faint">
      <span aria-hidden className="h-px min-w-6 flex-1 bg-border" />
      {!previous && look.sourceMissing ? (
        <span>
          {t(
            'components.native-chat.notices.forkedFromUnknown',
            NATIVE_CHAT_NOTICE_COPY.forkedFromUnknown
          )}
        </span>
      ) : openForkSource ? (
        <button
          type="button"
          className="inline-flex min-w-0 max-w-[80%] items-center gap-1.5 rounded-full border border-border bg-foreground/5 px-2.5 py-1 text-xs hover:bg-foreground/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          onClick={() => openForkSource(look.sourceSessionId)}
        >
          <Icon aria-hidden className="size-3.5 shrink-0" />
          <span className="shrink-0">{label}</span>
          {name && (
            <span className="min-w-0 truncate font-semibold text-chat-foreground">{name}</span>
          )}
          <span aria-hidden className="inline-block shrink-0 rtl:rotate-180">
            ›
          </span>
        </button>
      ) : (
        <span className="min-w-0 truncate">
          {label} {name}
        </span>
      )}
      <span aria-hidden className="h-px min-w-6 flex-1 bg-border" />
    </div>
  )
  return !previous && look.sourceKeepsSchedules ? (
    <div>
      {divider}
      <p className="pb-2 text-center text-xs text-chat-foreground-faint">
        {t(
          'components.native-chat.notices.forkedFromSchedules',
          NATIVE_CHAT_NOTICE_COPY.forkedFromSchedules
        )}
      </p>
    </div>
  ) : (
    divider
  )
}
