// An item the bot asked the owner about, in its chat: while the ask waits, a card with the asking bot,
// a "Needs you" tag, the question (two lines at most), Reply, and the ask's quick replies when it has
// them; once answered, closed or replaced, one quiet line with what was answered. It reads the item
// live, so the card turns quiet wherever the answer came from.
import { useEffect, useState } from 'react'
import { Check } from 'lucide-react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { Button } from '@/components/ui/button'
import { BotAvatar } from '@/components/bots/BotAvatar'
import { useBotForWorkspace } from '@/components/bots/bot-workspace'
import { botHostTakes } from '@/components/bots/bot-host-capability'
import { botErrorMessage } from '@/components/bots/bot-presentation'
import { useBotItemView, rereadBotItemView } from '@/components/bots/items/use-bot-item-view'
import { commentOnBotItem } from '@/components/bots/items/use-bot-items'
import type { BotRef } from '@/lib/bot-hosts'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotItemNoteItem } from '../../../../../shared/bots/bot-item-note'
import { BOTS_ITEM_ANSWER_OPEN_QUESTION_RUNTIME_CAPABILITY } from '../../../../../shared/bot-runtime-capabilities'
import {
  botItemQuestionLine,
  botItemQuickReplyText,
  type BotItemQuickReply
} from '../../../../../shared/bots/bot-item-ask'
import { nativeChatBotAskState } from './native-chat-bot-ask-state'
import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import { useNativeChatVisualOwner } from '../media/visuals/native-chat-visual-owner'
import {
  setNativeChatItemAnswerTarget,
  useNativeChatItemAnswerRing,
  useNativeChatItemAnswerScope
} from './native-chat-item-answer-target'

/** How long the chip's ring stays on the card it scrolled to. */
const RING_MS = 1600

/** Cards that already flashed on arrival: a card the window remounts doesn't flash again. */
const flashed = new Set<string>()

function focusComposer(scope: string): void {
  const field = document.querySelector<HTMLElement>(
    `[data-native-chat-composer-scope="${CSS.escape(scope)}"] [contenteditable="true"]`
  )
  field?.focus()
}

function useRingOn(scope: string | null, rowId: string): boolean {
  const at = useNativeChatItemAnswerRing(scope, rowId)
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (at === null) {
      return undefined
    }
    setNow(Date.now())
    const timer = setTimeout(() => setNow(Date.now()), RING_MS)
    return () => clearTimeout(timer)
  }, [at])
  return at !== null && now - at < RING_MS
}

export function NativeChatBotNeedsYouCards({
  items,
  rowId
}: {
  items: readonly BotItemNoteItem[]
  /** The transcript row that draws the cards. */
  rowId: string
}): React.JSX.Element | null {
  const bot = useBotForWorkspace(useNativeChatVisualOwner()?.worktreeId ?? null)
  if (!bot) {
    return null
  }
  return (
    <div className="flex flex-col gap-1.5">
      {items.map((item) => (
        <NeedsYouCard key={item.uid} bot={bot} item={item} rowId={rowId} />
      ))}
    </div>
  )
}

function NeedsYouCard({
  bot,
  item,
  rowId
}: {
  bot: Bot
  item: BotItemNoteItem
  rowId: string
}): React.JSX.Element {
  const t = useTranslate()
  const ref: BotRef = { hostId: bot.hostId, id: bot.id }
  const read = useBotItemView(ref, item.uid)
  const state = nativeChatBotAskState(read.item, read.events, read.eventsRead)
  const scope = useNativeChatItemAnswerScope()
  const ringOn = useRingOn(scope?.draftScopeKey ?? null, rowId)
  const flashKey = `${rowId}\0${item.uid}`
  const [flash] = useState(() => state.kind !== 'settled' && !flashed.has(flashKey))
  useEffect(() => {
    flashed.add(flashKey)
  }, [flashKey])
  const answerable =
    scope !== null && botHostTakes(ref, BOTS_ITEM_ANSWER_OPEN_QUESTION_RUNTIME_CAPABILITY)
  if (state.kind === 'settled') {
    return (
      <div
        data-bot-needs-you-settled=""
        className="flex h-6 min-w-0 items-center gap-1.5 text-sm text-chat-foreground-faint"
      >
        <Check aria-hidden className="size-3.5 shrink-0" />
        <span className="shrink-0 font-medium text-chat-foreground">{bot.name}</span>
        <span className="min-w-0 truncate">
          {state.question ?? item.title}
          {state.answer
            ? ` · ${t('components.native-chat.needsYou.youAnswered', 'You: {{answer}}', {
                answer: botItemQuestionLine(state.answer)
              })}`
            : ''}
        </span>
      </div>
    )
  }
  const question = state.kind === 'open' ? state.decision.question : item.title
  const reply = (): void => {
    if (state.kind !== 'open' || !scope) {
      return
    }
    setNativeChatItemAnswerTarget(scope.draftScopeKey, {
      bot: ref,
      uid: item.uid,
      itemNumber: item.number,
      questionEventId: state.askId,
      sender: bot.name,
      excerpt: botItemQuestionLine(state.decision.question),
      rowId
    })
    focusComposer(scope.draftScopeKey)
  }
  const pick = (quick: BotItemQuickReply): void => {
    if (state.kind !== 'open') {
      return
    }
    commentOnBotItem(
      ref,
      item.uid,
      botItemQuickReplyText(state.shape, state.decision, quick),
      [],
      createNonSecureContextUuid(),
      state.askId,
      false,
      [],
      [],
      true
    )
      .catch((error: unknown) => toast.error(botErrorMessage(error)))
      .finally(() => rereadBotItemView(ref, item.uid))
  }
  return (
    <div
      data-bot-needs-you=""
      data-ringed={ringOn || undefined}
      className={cn(
        'rounded-lg border border-agent-question/45 bg-agent-question/[0.04] px-2.5 py-2 transition-shadow duration-200 motion-reduce:transition-none',
        // One amber flash on arrival, kept under reduced motion: it says something needs you.
        flash && 'native-chat-needs-you-flash',
        ringOn && 'ring-2 ring-agent-question/60'
      )}
    >
      <div className="flex min-w-0 items-center gap-1.5">
        <BotAvatar bot={bot} className="size-4 shrink-0 rounded-sm border-0 text-3xs" />
        <span className="min-w-0 truncate text-sm font-medium text-chat-foreground">
          {bot.name}
        </span>
        <span className="ml-auto flex shrink-0 items-center gap-1 rounded-full bg-agent-question/[0.12] px-1.5 py-px text-xs font-medium text-agent-question-text dark:text-agent-question">
          <span aria-hidden className="size-1.5 rounded-full bg-agent-question" />
          {t('components.native-chat.needsYou.tag', 'Needs you')}
        </span>
      </div>
      <p className="mt-1 line-clamp-2 pl-5.5 text-sm text-chat-foreground-strong">
        {botItemQuestionLine(question)}
      </p>
      {state.kind === 'open' && answerable ? (
        <div className="mt-1.5 flex flex-wrap gap-1.5 pl-5.5">
          <Button type="button" size="xs" variant="outline" onClick={reply}>
            {t('components.native-chat.needsYou.reply', 'Reply')}
          </Button>
          {state.decision.replies.map((quick) => (
            <Button
              key={quick.label}
              type="button"
              size="xs"
              variant="outline"
              onClick={() => pick(quick)}
            >
              {quick.label}
            </Button>
          ))}
        </div>
      ) : null}
    </div>
  )
}
