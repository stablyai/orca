// A wish's page in the open item's place: what somebody wants, the change on today's text, and the answers.
import { useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { isBotHostAway } from '@/lib/bot-host-views'
import { callBotRpc } from '@/lib/bot-hosts'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import type { Bot } from '#shared/bot-types'
import { botWishCard, botWishRests, type BotWishAnswer } from '#shared/bots/wishes/bot-wish-card'
import { NativeChatMessageTimestamp } from '../../native-chat/messages/rows/NativeChatMessageTimestamp'
import { botErrorMessage } from '../core/bot-presentation'
import { BotItemActivityCard, BotItemActorAvatar } from '../items/activity/BotItemActivityCard'
import type { BotItemRestoreResult } from '../items/bot-item-cold-restore'
import { BOT_ITEM_GUTTER } from '../items/bot-item-gutter'
import { useBotItemOffline } from '../items/bot-item-offline-context'
import { NeedsYouTag } from '../items/comments/BotItemCommentCard'
import {
  BOT_ITEM_OPEN_QUESTION_TEXT,
  BotItemQuickReplyRows
} from '../items/questions/BotItemQuickReplyRows'
import { BotWishTextChange } from './BotWishTextChange'
import { isBotWishGone, useBotWishPage } from './use-bot-wishes'

const TEXT = 'text-[13px] leading-[19px]'

// What was typed to the bot, by request, until its host has it, as on the phone.
const unsentWords = new Map<string, string>()

export function BotWishPage({
  bot,
  id,
  onRestored
}: {
  bot: Bot
  id: string
  /** Of a page reopened after a restart. */
  onRestored?: (result: BotItemRestoreResult) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const offline = useBotItemOffline()
  const { page, error, refresh } = useBotWishPage(bot, id)
  const [sending, setSending] = useState(false)
  const [typed, setTyped] = useState(() => unsentWords.get(id) ?? '')
  const type = (words: string): void => {
    unsentWords.set(id, words)
    setTyped(words)
  }
  const card = useMemo(() => page && botWishCard(page, bot.name, t), [page, bot.name, t])
  useEffect(() => {
    if (page) {
      onRestored?.('shown')
    } else if (error) {
      const failed = isBotHostAway(bot.hostId) ? 'offline' : 'read_failed'
      onRestored?.(isBotWishGone(error) ? 'missing' : failed)
    }
  }, [page, error, onRestored, bot.hostId])
  if (!page || !card) {
    return error ? (
      <p role="alert" className={cn('pt-4 text-xs text-muted-foreground', BOT_ITEM_GUTTER)}>
        {botErrorMessage(error)}
      </p>
    ) : null
  }
  const { mark, told, decided } = page
  const viewer = bot.shareViewer
  const nameOf = (by: string | null, you: string): string =>
    by ??
    (viewer ? (viewer.ownerName ?? t('settings.bots.memoryHistory.theOwner', 'the owner')) : you)
  const toldBy = told && nameOf(told.by, t('bots.items.activity.you', 'You'))
  const send = async (answer: BotWishAnswer | { words: string }): Promise<void> => {
    if (!mark || offline || sending) {
      return
    }
    setSending(true)
    const params = { botId: bot.id, id, mark }
    const sent = unsentWords.get(id)
    try {
      if (answer === 'yes' || answer === 'no') {
        await callBotRpc(bot, 'bots.wishes.decide', { ...params, yes: answer === 'yes' })
      } else {
        const words = answer === 'both' ? null : answer.words
        await callBotRpc(bot, 'bots.wishes.say', { ...params, words })
      }
      // What was typed on while it was sent stays.
      if (unsentWords.get(id) === sent) {
        unsentWords.delete(id)
        setTyped('')
      }
    } catch (failure) {
      toast.error(botErrorMessage(failure))
    }
    await refresh()
    setSending(false)
  }
  const say = (words: string): boolean => {
    if (words.trim()) {
      void send({ words })
    }
    return false
  }
  const rests = botWishRests(page)
  const name = nameOf(decided?.by ?? null, t('bots.wish.you', 'you'))
  const status = {
    open: t('bots.items.status.needsYou', 'Needs you'),
    told: t('bots.wish.working', '{{name}} is working on it', { name: bot.name }),
    saving: t('bots.wish.saving', 'Orca can’t tell yet if this was saved'),
    approved: t('bots.wish.approvedBy', 'Approved by {{name}}', { name }),
    declined: t('bots.wish.declinedBy', 'Declined by {{name}}', { name })
  }[page.status]
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className={cn('flex flex-col border-b border-border/60 pt-1 pb-3', BOT_ITEM_GUTTER)}>
        <h2 className="text-[15px] font-semibold leading-[21px] wrap-anywhere text-foreground first-letter:uppercase">
          {page.title}
        </h2>
        <div className="mt-1.5 flex items-center gap-2 text-xs">
          <span
            className={cn(
              'size-2 shrink-0 rounded-full',
              rests ? 'bg-muted-foreground/60' : 'bg-agent-question'
            )}
          />
          <span role="status" className="font-medium text-foreground">
            {status}
          </span>
          <NativeChatMessageTimestamp
            timestamp={decided?.at ?? page.createdAt}
            className="text-muted-foreground"
          />
        </div>
      </div>
      <div
        className={cn(
          'scrollbar-sleek flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto pt-4 pb-6',
          BOT_ITEM_GUTTER
        )}
      >
        <BotItemActivityCard
          avatar={
            <BotItemActorAvatar bot={bot} actor={{ kind: 'bot', botId: bot.id }} name={bot.name} />
          }
          name={bot.name}
          at={page.createdAt}
          tag={rests ? null : <NeedsYouTag />}
        >
          <p className={cn(TEXT, 'wrap-anywhere')}>{card.sentence}</p>
          <div className="mt-3 rounded-lg bg-background/70 dark:bg-background/35">
            {card.texts.map((text) => (
              <BotWishTextChange key={text.caption} {...text} />
            ))}
          </div>
          {card.answers.length > 0 ? (
            <div className="mt-3">
              {card.question ? (
                <p className={cn(BOT_ITEM_OPEN_QUESTION_TEXT, TEXT, 'text-foreground')}>
                  {card.question}
                </p>
              ) : null}
              <BotItemQuickReplyRows
                // A press begun on an earlier version is not for this one.
                key={mark}
                question={card.question ?? card.sentence}
                quickReplies={card.answers}
                sendDisabled={offline || sending}
                onPick={({ label }) => {
                  const picked = card.answers.find((entry) => entry.label === label)
                  void (picked && send(picked.answer))
                }}
                onOther={say}
                other={typed}
                onOtherChange={type}
              />
            </div>
          ) : null}
        </BotItemActivityCard>
        {told && toldBy ? (
          <BotItemActivityCard
            avatar={<BotItemActorAvatar bot={bot} actor={{ kind: 'owner' }} name={toldBy} />}
            name={toldBy}
            at={told.at}
          >
            <p className={cn(TEXT, 'whitespace-pre-wrap wrap-anywhere')}>
              {told.words ?? t('bots.wish.both', 'Both, {{bot}} combines them', { bot: bot.name })}
            </p>
          </BotItemActivityCard>
        ) : null}
      </div>
    </div>
  )
}
