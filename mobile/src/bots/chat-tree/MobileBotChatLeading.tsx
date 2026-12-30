// A bot chat row's leading glyph on the phone: where it came from, its state on the icon's corner.
import { memo, useId } from 'react'
import { View, type ViewStyle } from 'react-native'
import { Circle, Defs, Mask, Rect } from 'react-native-svg'
import { CalendarClock, House, MessageSquare } from 'lucide-react-native'
import {
  AGENT_STATE_DOT_SIZE,
  AgentQuestionIcon,
  AgentStateDot
} from '../../agents/presentation/AgentStateDot'
import {
  AgentWorkingSpinner,
  WORKING_BADGE_SIZE
} from '../../agents/presentation/AgentWorkingSpinner'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import {
  isConnectorChatOrigin,
  type BotChatTreeChat
} from '../../../../src/shared/bots/chat-tree/bot-chat-tree'
import { CONNECTOR_SOURCE_NAMES } from '../../../../src/shared/connectors/external-conversation-link'
import {
  MobileConnectorSourceIcon,
  SOURCE_ICON_VIEW_BOX
} from '../connectors/MobileConnectorSourceIcon'

type LeadingChat = Pick<BotChatTreeChat, 'origin' | 'live' | 'homeOf' | 'waitsOnBackground'>

/** The chat's icon always, its state on the icon's corner (as the desktop sidebar's badge). */
export const ChatBadgedIcon = memo(function ChatBadgedIcon({
  homeOf,
  live,
  waitsOnBackground,
  origin: from
}: LeadingChat) {
  // Another person's Home Chat draws a house, as the viewer's own does.
  const chat = { origin: homeOf ? 'home' : from, live } as const
  const badgeSize =
    chat.live === 'needs-you'
      ? AGENT_STATE_DOT_SIZE
      : waitsOnBackground
        ? MONITORING_BADGE_SIZE
        : WORKING_BADGE_SIZE
  const size = isConnectorChatOrigin(chat.origin) ? SOURCE_SIZE : LUCIDE_SIZE
  return (
    <View style={{ width: size, height: size }}>
      <ChatIcon chat={chat} badgeSize={chat.live === 'idle' ? undefined : badgeSize} />
      {chat.live === 'replying' ? (
        waitsOnBackground ? (
          <View style={badgePosition}>
            <AgentStateDot state="monitoring" size={badgeSize} decorative />
          </View>
        ) : (
          <AgentWorkingSpinner size={badgeSize} style={badgePosition} />
        )
      ) : chat.live === 'needs-you' ? (
        <View style={badgePosition}>
          <AgentQuestionIcon size={badgeSize} />
        </View>
      ) : null}
    </View>
  )
})

const SOURCE_SIZE = 14
const LUCIDE_SIZE = 15
// The badge sits 2 pt past the icon's corner, with a 1 pt gap cut around it.
const MONITORING_BADGE_SIZE = 7
const BADGE_OVERHANG = 2
const badgePosition: ViewStyle = {
  position: 'absolute',
  right: -BADGE_OVERHANG,
  bottom: -BADGE_OVERHANG
}

function useCutout(badgeSize: number | undefined, size: number, viewBox: number) {
  const id = `chat-badge-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`
  if (badgeSize === undefined) {
    return { mask: undefined, defs: null }
  }
  const unit = viewBox / size
  const center = size - (badgeSize / 2 - BADGE_OVERHANG)
  return {
    mask: `url(#${id})`,
    defs: (
      <Defs>
        <Mask id={id} maskUnits="userSpaceOnUse" x={0} y={0} width={viewBox} height={viewBox}>
          <Rect x={0} y={0} width={viewBox} height={viewBox} fill="white" />
          <Circle
            cx={center * unit}
            cy={center * unit}
            r={(badgeSize / 2 + 1) * unit}
            fill="black"
          />
        </Mask>
      </Defs>
    )
  }
}

function ChatIcon({ chat, badgeSize }: { chat: LeadingChat; badgeSize?: number }) {
  const colors = useMobileColors()
  const { mask, defs } = useCutout(
    badgeSize,
    isConnectorChatOrigin(chat.origin) ? SOURCE_SIZE : LUCIDE_SIZE,
    isConnectorChatOrigin(chat.origin) ? SOURCE_ICON_VIEW_BOX[chat.origin] : 24
  )
  if (isConnectorChatOrigin(chat.origin)) {
    return (
      <MobileConnectorSourceIcon source={chat.origin} mask={mask}>
        {defs}
      </MobileConnectorSourceIcon>
    )
  }
  switch (chat.origin) {
    case 'home':
      return (
        <House size={LUCIDE_SIZE} color={colors.textSecondary} mask={mask}>
          {defs}
        </House>
      )
    case 'automation':
      return (
        <CalendarClock size={LUCIDE_SIZE} color={colors.textSecondary} mask={mask}>
          {defs}
        </CalendarClock>
      )
    case 'side':
      return (
        <MessageSquare size={LUCIDE_SIZE} color={colors.textSecondary} mask={mask}>
          {defs}
        </MessageSquare>
      )
  }
}

/** A chat row's spoken name: title, kind, state; the kind skipped when the title already says it. */
export function useMobileBotChatLabel(chat: LeadingChat, title: string): string {
  const t = useMobileTranslation()
  const kind = chat.homeOf
    ? t('bots.chats.personHome', '{{name}}’s Home', { name: chat.homeOf })
    : chat.origin === 'home'
      ? t('bots.chats.home', 'Home Chat')
      : chat.origin === 'slack'
        ? t('bots.chats.kindSlack', 'Slack thread')
        : chat.origin === 'linear'
          ? t('bots.chats.kindLinear', 'Linear issue')
          : chat.origin === 'github'
            ? t('bots.chats.kindGithub', 'GitHub thread')
            : chat.origin === 'plugin'
              ? t('bots.chats.kindPlugin', 'Chat app')
              : isConnectorChatOrigin(chat.origin)
                ? t('bots.chats.kindConnector', '{{source}} chat', {
                    source: CONNECTOR_SOURCE_NAMES[chat.origin]
                  })
                : chat.origin === 'automation'
                  ? t('bots.chats.kindAutomation', 'Automation run')
                  : t('bots.chats.kindSide', 'Side chat')
  const state =
    chat.live === 'replying'
      ? chat.waitsOnBackground
        ? t('bots.activity.waitsOnBackground', 'Waiting on its background task')
        : t('bots.chats.replyingState', 'Replying')
      : chat.live === 'needs-you'
        ? t('bots.chats.waiting', 'Waiting for you')
        : null
  return [title, kind === title ? null : kind, state].filter(Boolean).join(', ')
}
