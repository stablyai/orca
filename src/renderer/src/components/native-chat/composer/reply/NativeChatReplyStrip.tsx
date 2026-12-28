import { useEffect, useRef, useState } from 'react'
import { ArrowUpRight, Reply, X } from 'lucide-react'
import { Trans } from 'react-i18next'
import { Collapse } from '@/components/ui/collapse'
import { i18n } from '@/i18n/i18n'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { formatAgentTypeLabel } from '../../../../../../shared/agent-status/presentation/agent-type-label'
import {
  cancelNativeChatReplyTarget,
  nativeChatReplyWasCancelled,
  useNativeChatReplyTarget,
  type NativeChatReplyTarget
} from '@/store/native-chat/replies/native-chat-reply-target'
import {
  NATIVE_CHAT_MESSAGES_CHANGED_EVENT,
  requestNativeChatMessageReveal
} from './native-chat-reply-context'

const ANNOUNCE_DELAY_MS = 100
const EXCERPT_CLASS =
  'min-w-0 truncate @max-[16em]/reply:line-clamp-2 @max-[16em]/reply:whitespace-normal [overflow-wrap:anywhere]'

/** "Replying to …" at the top of the message box: names the message the next send answers. */
export function NativeChatReplyStrip({
  scopeKey,
  agent,
  onDone
}: {
  scopeKey: string
  agent?: string
  /** Hands the user back to the message box after Cancel. */
  onDone: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const target = useNativeChatReplyTarget(scopeKey)
  // A quote rebuilt from sent text names the agent it was written for; the send keeps that name too.
  const agentName =
    target?.agentLabel ??
    (agent ? formatAgentTypeLabel(agent) : t('components.native-chat.reply.agentFallback', 'Agent'))
  // Whole sentences per author, so each language words "your message" and a name its own way.
  const words = !target
    ? null
    : target.author === 'user'
      ? {
          short: t('bots.groups.you', 'You'),
          label: t('components.native-chat.reply.replyingToYouLabel', 'Replying to your message'),
          heading: t(
            'components.native-chat.reply.replyingToYouName',
            'Replying to <name>your message</name>'
          )
        }
      : {
          short: agentName,
          label: t('components.native-chat.reply.replyingToLabel', 'Replying to {{name}}', {
            name: agentName
          }),
          heading: t(
            'components.native-chat.reply.replyingToName',
            'Replying to <name>{{name}}</name>',
            {
              name: agentName
            }
          )
        }
  const announcement = words
    ? words.label
    : // Only a user's cancel is announced; a send that uses the reply ends it silently.
      nativeChatReplyWasCancelled(scopeKey)
      ? t('components.native-chat.reply.cancelled', 'Reply cancelled')
      : ''
  const liveRef = useRef<HTMLSpanElement>(null)
  const targetId = target?.id
  useEffect(() => {
    const live = liveRef.current
    if (!live) {
      return
    }
    // A newly picked reply may have the same words as the last; clearing first, then speaking in a
    // later task, makes screen readers hear it again.
    live.textContent = ''
    const timer = setTimeout(() => {
      live.textContent = announcement
    }, ANNOUNCE_DELAY_MS)
    return () => clearTimeout(timer)
  }, [announcement, targetId])
  const open = Boolean(target && words)
  const [lastRow, setLastRow] = useState<{
    target: NativeChatReplyTarget
    words: NonNullable<typeof words>
  } | null>(() => (target && words ? { target, words } : null))
  if (target && words && (lastRow?.target !== target || lastRow.words.label !== words.label)) {
    setLastRow({ target, words })
  }
  return (
    <>
      {/* Always mounted, so screen readers hear each change rather than a region appearing. */}
      <span ref={liveRef} className="sr-only" role="status" aria-live="polite" />
      <Collapse open={open}>
        {lastRow ? (
          <ReplyStripRow
            key={lastRow.target.id}
            words={lastRow.words}
            target={lastRow.target}
            onCancel={() => cancelNativeChatReplyTarget(scopeKey)}
            onDone={onDone}
          />
        ) : null}
      </Collapse>
    </>
  )
}

function ReplyStripRow({
  words,
  target,
  onCancel,
  onDone
}: {
  words: { label: string; heading: string; short: string }
  target: NativeChatReplyTarget
  onCancel: () => void
  onDone: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const ref = useRef<HTMLDivElement>(null)
  // A reply rebuilt from sent text names no message: it keeps its quote and offers no jump.
  const linked = target.messageId !== ''
  // A rewind or clear can take the message out of this chat.
  const [available, setAvailable] = useState(true)
  // Passive, so the transcript's layout-time answer is already listening; asked again whenever
  // the transcript's messages change, so a removed or returning original shows correctly.
  useEffect(() => {
    if (!linked) {
      return
    }
    const probe = (): void =>
      setAvailable(requestNativeChatMessageReveal(ref.current, target, { probe: true }))
    probe()
    const root = ref.current?.closest('[data-native-chat-root]')
    root?.addEventListener(NATIVE_CHAT_MESSAGES_CHANGED_EVENT, probe)
    return () => root?.removeEventListener(NATIVE_CHAT_MESSAGES_CHANGED_EVENT, probe)
  }, [linked, target])
  const snippet = target.excerpt.split(/\r?\n/).find((line) => line.trim()) ?? ''
  const showOriginal = t('components.native-chat.reply.showOriginal', 'Show the original message')
  const unavailable = t('components.native-chat.reply.originalUnavailable', 'Message unavailable')
  const cancelLabel = t('components.native-chat.reply.cancel', 'Cancel reply')
  return (
    <div
      ref={ref}
      role="group"
      aria-label={words.label}
      className="@container/reply mb-1.5 grid min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-1.5 rounded-lg bg-muted/70 py-1 pr-1 pl-2 text-xs text-muted-foreground"
    >
      <Reply aria-hidden className="size-3.5 @max-[16em]/reply:size-3" />
      <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 @max-[16em]/reply:contents">
        {/* One sentence, so each language orders "Replying to" and the name its own way. */}
        <span className="truncate @max-[16em]/reply:hidden" title={words.label}>
          <Trans
            i18n={i18n}
            defaults={words.heading}
            components={{ name: <span className="font-medium text-foreground" /> }}
          />
        </span>
        <span
          className="-mx-0.5 hidden truncate text-2xs font-medium text-foreground @max-[16em]/reply:block"
          title={words.label}
        >
          {words.short}
        </span>
        {!linked ? (
          <span
            className={cn(EXCERPT_CLASS, 'flex-[1_1_10em] @max-[16em]/reply:col-span-full')}
            title={snippet}
          >
            {snippet}
          </span>
        ) : available ? (
          <button
            type="button"
            title={showOriginal}
            aria-label={`${showOriginal}: ${snippet}`}
            onClick={(event) => {
              // detail 0: activated from the keyboard (Enter or Space), not a pointer click.
              const fromKeyboard = event.detail === 0
              if (
                !requestNativeChatMessageReveal(ref.current, target, {
                  probe: false,
                  focus: fromKeyboard
                })
              ) {
                setAvailable(false)
              }
            }}
            className={cn(
              '@max-[16em]/reply:col-span-full @max-[16em]/reply:min-h-5 @max-[16em]/reply:justify-between @max-[16em]/reply:pr-1.5',
              'group/snip flex min-w-0 flex-[1_1_10em] items-center gap-1 rounded-sm text-left text-muted-foreground',
              'hover:text-foreground focus-visible:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
            )}
          >
            <span
              className={cn(
                EXCERPT_CLASS,
                'group-hover/snip:underline group-focus-visible/snip:underline'
              )}
            >
              {snippet}
            </span>
            <ArrowUpRight aria-hidden className="size-3 shrink-0 opacity-70" />
          </button>
        ) : (
          // The cue never truncates; only the snippet after it does, and its words stay in the title.
          <span
            className="flex min-w-0 flex-[1_1_14em] items-center gap-1 @max-[16em]/reply:col-span-full @max-[16em]/reply:block"
            title={snippet ? `${unavailable}: ${snippet}` : unavailable}
          >
            <span className="max-w-full shrink-0 italic [overflow-wrap:anywhere]">
              {unavailable}
            </span>
            {snippet ? (
              <span className={EXCERPT_CLASS}>
                <span className="@max-[16em]/reply:hidden">· </span>
                {snippet}
              </span>
            ) : null}
          </span>
        )}
      </div>
      <button
        type="button"
        aria-label={cancelLabel}
        title={cancelLabel}
        onClick={() => {
          onCancel()
          onDone()
        }}
        className="col-start-3 row-start-1 flex size-6 items-center justify-center rounded-md hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <X className="size-3.5" />
      </button>
    </div>
  )
}
