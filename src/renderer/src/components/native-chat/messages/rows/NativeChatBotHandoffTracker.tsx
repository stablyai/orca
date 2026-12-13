// Requests one turn sent to two or more bots as one summary row: how many bots, each bot's picture
// with how its part stands, and how many are done. Opened, each request is its own row with its answer.
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { useBots } from '@/lib/bot-catalog'
import type { Bot } from '../../../../../../shared/bot-types'
import type { BotRequestCard } from '../../../../../../shared/bots/bot-request-card'
import type { BotRequestCardDot } from '../../../../../../shared/bots/bot-request-card-view'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { nativeChatTrackedBotRequest } from '../../../../../../shared/native-chat/transcript/bot-chat/native-chat-bot-chat-rows'
import { nativeChatNoticeBlock } from '../../../../../../shared/native-chat/transcript/notices/native-chat-notice'
import { BotAvatar, CarriedBotAvatar } from '../../../bots/BotAvatar'
import { NativeChatBotRequestCard } from '../../NativeChatBotRequestCard'
import { useNativeChatDisclosure } from '../disclosure/native-chat-disclosure-store'
import { TRACKED_BADGE, trackedRequestState, useBotRequestView } from '../../use-bot-request-view'
import {
  NativeChatEventIcon,
  NativeChatEventRow,
  type NativeChatEventBadge
} from '../events/NativeChatEventRow'
import { REQUEST_ICON } from '../events/NativeChatSentSessionRequest'

/** Pictures past this many fold into "+N". */
const MAX_AVATARS = 4

type Member = { message: NativeChatMessage; card: BotRequestCard }

function membersOf(handoffs: readonly NativeChatMessage[]): Member[] {
  return handoffs.flatMap((message) => {
    const card = nativeChatTrackedBotRequest(message)
    return card ? [{ message, card }] : []
  })
}

/** One bot's picture with how its request stands; reports that state for the summary. */
function KnownMemberMark({
  bot,
  member,
  onDot
}: {
  bot: Bot
  member: Member
  onDot: (id: string, dot: BotRequestCardDot | null) => void
}): React.JSX.Element {
  const { view } = useBotRequestView(bot, member.card, member.message.timestamp)
  const dot = view.trackedDot
  const id = member.message.id
  useEffect(() => {
    onDot(id, dot)
    // A bot deleted meanwhile draws the fallback mark, which reports nothing.
    return () => onDot(id, null)
  }, [onDot, id, dot])
  return (
    <NativeChatEventIcon badge={dot ? TRACKED_BADGE[dot] : null}>
      <BotAvatar bot={bot} className="size-3.5 rounded-[4px]" />
    </NativeChatEventIcon>
  )
}

function MemberMark({
  bots,
  member,
  onDot
}: {
  bots: readonly Bot[]
  member: Member
  onDot: (id: string, dot: BotRequestCardDot | null) => void
}): React.JSX.Element {
  const bot = bots.find((entry) => entry.id === member.card.toBotId)
  if (bot) {
    return <KnownMemberMark bot={bot} member={member} onDot={onDot} />
  }
  // A bot this window doesn't list has nothing to read.
  return (
    <NativeChatEventIcon>
      <CarriedBotAvatar
        name={member.card.toBotName}
        avatar={null}
        className="size-3.5 rounded-[4px]"
      />
    </NativeChatEventIcon>
  )
}

/** The summary mark: a spinner while any bot works, then any ask for permission, then a failure. */
function summaryBadge(dots: readonly (BotRequestCardDot | null)[]): NativeChatEventBadge | null {
  if (dots.includes('working')) {
    return 'running'
  }
  if (dots.includes('permission')) {
    return 'needs-input'
  }
  return dots.includes('interrupted') ? 'failed' : null
}

export const NativeChatBotHandoffTracker = memo(function NativeChatBotHandoffTracker({
  handoffs,
  revealedMember
}: {
  /** Oldest first; two or more. */
  handoffs: readonly NativeChatMessage[]
  /** The message a navigation lands on: one of its requests opens it. */
  revealedMember?: string
}): React.JSX.Element {
  const t = useTranslate()
  const { open, setOpen } = useNativeChatDisclosure(`bot-handoffs:${handoffs[0]!.id}`, false)
  const revealed = handoffs.some((message) => message.id === revealedMember)
  useLayoutEffect(() => {
    if (revealed) {
      setOpen(true)
    }
  }, [revealed, setOpen])
  const bots = useBots()
  const members = useMemo(() => membersOf(handoffs), [handoffs])
  const [dots, setDots] = useState<ReadonlyMap<string, BotRequestCardDot | null>>(new Map())
  const onDot = useCallback((id: string, dot: BotRequestCardDot | null) => {
    setDots((current) => {
      if (current.has(id) && current.get(id) === dot) {
        return current
      }
      const next = new Map(current)
      next.set(id, dot)
      return next
    })
  }, [])
  const memberDots = members.map(({ message }) => dots.get(message.id) ?? null)
  const done = memberDots.filter((dot) => dot === 'done').length
  const total = members.length
  const botCount = new Set(members.map(({ card }) => card.toBotId)).size
  const purposes = new Set(members.map(({ card }) => card.purpose))
  // One bot can be sent two requests in a turn, so the count may be one.
  const headline =
    purposes.size > 1
      ? t('components.native-chat.botHandoffs.sentTo', 'Sent to {{count}} bots', {
          count: botCount,
          defaultValue_one: 'Sent to {{count}} bot'
        })
      : purposes.has('question')
        ? t('components.native-chat.botHandoffs.asked', 'Asked {{count}} bots', {
            count: botCount,
            defaultValue_one: 'Asked {{count}} bot'
          })
        : t('components.native-chat.botHandoffs.handedTo', 'Handed to {{count}} bots', {
            count: botCount,
            defaultValue_one: 'Handed to {{count}} bot'
          })
  const progress = t('components.native-chat.botHandoffs.progress', '{{done}}/{{total}} done', {
    done,
    total
  })
  // Each bot by name with how its part stands, for screen readers, which hear none of the marks.
  const standings = members.map(({ card }, index) => {
    const name = bots.find((entry) => entry.id === card.toBotId)?.name ?? card.toBotName
    const dot = memberDots[index]
    return dot ? trackedRequestState(dot, name) : name
  })
  const more = Math.max(0, total - MAX_AVATARS)
  return (
    <NativeChatEventRow
      icon={REQUEST_ICON}
      badge={summaryBadge(memberDots)}
      label={[headline, progress, ...standings].join(', ')}
      open={open}
      onOpenChange={setOpen}
      detailsAreRows
      chevronInline
      details={
        <div className="flex flex-col gap-1">
          {members.map(({ message, card }) => (
            <NativeChatBotRequestCard
              key={message.id}
              card={card}
              cardId={message.id}
              timestamp={message.timestamp}
              fallback={nativeChatNoticeBlock(message.blocks)?.text ?? ''}
              tracked
            />
          ))}
        </div>
      }
    >
      <span className="shrink-0 text-chat-foreground">{headline}</span>
      <span
        data-native-chat-bot-handoff-marks=""
        className="flex shrink-0 items-center gap-1.5 pr-1"
      >
        {members.map((member, index) => (
          // Past the shown pictures, the rest still read how they stand for the count.
          <span key={member.message.id} hidden={index >= MAX_AVATARS} className="flex">
            <MemberMark bots={bots} member={member} onDot={onDot} />
          </span>
        ))}
        {more > 0 ? <span className="tabular-nums">{`+${more}`}</span> : null}
      </span>
      <span className="shrink-0 tabular-nums">{`· ${progress}`}</span>
    </NativeChatEventRow>
  )
})
