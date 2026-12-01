// Above the composer while it answers a Needs you question: the asking bot, its name, the question's
// first line and ×. Clicking the chip scrolls the transcript to the question and rings its card; ×
// lets the composer talk to the bot again, keeping the words.
import { CornerUpLeft, X } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { BotAvatar } from '@/components/bots/BotAvatar'
import { useBotForWorkspace } from '@/components/bots/bot-workspace'
import { targetBotChatRow } from '@/lib/agent-session/open/bot-link-item-target'
import {
  ringNativeChatItemAnswerCard,
  setNativeChatItemAnswerTarget,
  useNativeChatItemAnswerTarget,
  type NativeChatItemAnswerTarget
} from './native-chat-item-answer-target'

/** A structured composer's chip and placeholder while a Needs you Reply binds its draft; none in a
 *  queued message's edit box. */
export function useNativeChatItemAnswerChip(
  scope: string | undefined,
  transport: { sessionId: string; worktreeId?: string } | undefined
): { chip?: React.ReactNode; placeholder?: string; draftScopeKey?: string } {
  const t = useTranslate()
  const target = useNativeChatItemAnswerTarget(transport ? (scope ?? null) : null)
  if (!target || !scope) {
    return {}
  }
  return {
    draftScopeKey: target.draftScopeKey,
    chip: (
      <NativeChatItemAnswerChip
        scope={scope}
        target={target}
        sessionId={transport?.sessionId ?? null}
        worktreeId={transport?.worktreeId ?? null}
      />
    ),
    placeholder: t('components.native-chat.itemAnswer.placeholder', 'Reply…')
  }
}

export function NativeChatItemAnswerChip({
  scope,
  target,
  sessionId,
  worktreeId
}: {
  scope: string
  target: NativeChatItemAnswerTarget
  sessionId: string | null
  worktreeId: string | null
}): React.JSX.Element {
  const t = useTranslate()
  const bot = useBotForWorkspace(worktreeId)
  return (
    <div
      data-native-chat-item-answer-chip=""
      className="mb-1 flex min-w-0 items-center gap-1 px-1 pt-0.5 duration-150 animate-in fade-in-0 motion-reduce:animate-none"
    >
      <button
        type="button"
        className="flex h-6 min-w-0 max-w-full items-center gap-1.5 rounded-md bg-foreground/[0.05] px-1.5 text-xs text-chat-foreground-faint hover:bg-foreground/[0.08] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        aria-label={t(
          'components.native-chat.itemAnswer.chipLabel',
          'Replying to {{name}}: {{question}}',
          {
            name: target.sender,
            question: target.excerpt
          }
        )}
        onClick={() => {
          if (sessionId) {
            targetBotChatRow(sessionId, target.rowId, scope)
          }
          ringNativeChatItemAnswerCard(scope, target.rowId)
        }}
      >
        <CornerUpLeft aria-hidden className="size-3 shrink-0" />
        {bot ? (
          <BotAvatar bot={bot} className="size-3.5 shrink-0 rounded-sm border-0 text-3xs" />
        ) : null}
        <span className="shrink-0 font-medium text-chat-foreground">{target.sender}</span>
        <span className="min-w-0 truncate">{target.excerpt}</span>
      </button>
      <button
        type="button"
        className="flex size-6 shrink-0 items-center justify-center rounded-md text-chat-foreground-faint hover:bg-foreground/[0.06] hover:text-chat-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        aria-label={t('components.native-chat.itemAnswer.cancel', 'Stop replying')}
        onClick={() => setNativeChatItemAnswerTarget(scope, null)}
      >
        <X aria-hidden className="size-3" />
      </button>
    </div>
  )
}
