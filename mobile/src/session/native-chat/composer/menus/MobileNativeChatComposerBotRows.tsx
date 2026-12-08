// The `@` list's bot rows, as the desktop's: a bot with "Chats ›", and one level down "‹ Bot" over its chats.
import type { ReactNode } from 'react'
import { ChevronLeft, ChevronRight, RotateCcw } from 'lucide-react-native'
import { MobileBotAvatar } from '../../../../bots/MobileBotAvatar'
import { ChatBadgedIcon } from '../../../../bots/MobileBotChatLeading'
import { useNow } from '../../../../hooks/use-now'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { Text } from '../../../../ui/components/Text'
import { Icon } from '../../../../ui/icon'
import { cn, MotionSurface, Pressable, View } from '../../../../ui/primitives'
import { pressFillStyle } from '../../../../ui/press'
import { useUiColors } from '../../../../ui/theme/use-ui-colors'
import { formatTimeAgo } from '../../../../worktree/agent-lineage/agent-row-display'
import type { ComposerMenuRow, MentionBotRow } from './MobileNativeChatComposerMenu'

type BotRow = Extract<MentionBotRow, { kind: 'bot' }>

// Paper menu rows: 44 tall, 16 inset, 12 between the leading mark and the text.
const ROW_CLASS = 'min-h-11 flex-row items-center gap-3 px-4'
const MAIN_CLASS = 'flex-1 flex-row items-center gap-3 self-stretch py-[11px]'

function PressRow({
  className,
  children,
  ...props
}: {
  className: string
  children: ReactNode
  accessibilityLabel?: string
  accessibilityState?: { disabled?: boolean }
  disabled?: boolean
  hitSlop?: number
  onPress: () => void
}) {
  const colors = useUiColors()
  return (
    <Pressable accessibilityRole="button" {...props} className="self-stretch">
      {({ pressed }) => (
        <MotionSurface className={className} style={pressFillStyle(pressed, colors.fillPressed)}>
          {children}
        </MotionSurface>
      )}
    </Pressable>
  )
}

export function MobileNativeChatComposerBotRow({
  row,
  onPick,
  onOpenChats
}: {
  row: MentionBotRow
  onPick: (row: ComposerMenuRow) => void
  onOpenChats?: (row: BotRow) => void
}): React.JSX.Element {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const now = useNow(30_000, row.kind === 'bot-chat')
  const { bot } = row
  switch (row.kind) {
    case 'bot': {
      const note = bot.paused
        ? t('bots.chat.mentionPaused', 'Paused')
        : bot.own
          ? t('bots.chat.mentionOwnChats', 'Your other chats')
          : null
      return (
        <View className="min-h-11 flex-row items-center">
          <View className="flex-1">
            <PressRow
              className={cn(MAIN_CLASS, 'px-4')}
              accessibilityLabel={note ? `${bot.name}, ${note}` : bot.name}
              accessibilityState={{ disabled: bot.paused }}
              disabled={bot.paused}
              onPress={() => onPick(row)}
            >
              <MobileBotAvatar avatar={bot.avatar} size={20} />
              <View className="min-w-0 flex-1 gap-0.5">
                <Text tone={bot.paused ? 'faint' : 'foreground'} numberOfLines={1}>
                  {bot.name}
                </Text>
                {note ? (
                  <Text variant="subhead" tone={bot.paused ? 'faint' : 'muted'} numberOfLines={1}>
                    {note}
                  </Text>
                ) : null}
              </View>
            </PressRow>
          </View>
          {row.chats && onOpenChats ? (
            <PressRow
              className="flex-row items-center gap-1 self-stretch px-4"
              accessibilityLabel={`${bot.name}, ${t('components.native-chat.composer.botChats', 'Chats')}`}
              hitSlop={4}
              onPress={() => onOpenChats(row)}
            >
              <Text variant="subhead" tone="muted">
                {t('components.native-chat.composer.botChats', 'Chats')}
              </Text>
              <Icon icon={ChevronRight} size={16} color={colors.faintForeground} />
            </PressRow>
          ) : null}
        </View>
      )
    }
    case 'bot-back':
      return (
        <PressRow
          className={cn(ROW_CLASS, 'py-[11px]')}
          accessibilityLabel={t('components.native-chat.composer.backToBots', 'Back to bots')}
          onPress={() => onPick(row)}
        >
          <Icon icon={ChevronLeft} size={20} color={colors.mutedForeground} />
          <MobileBotAvatar avatar={bot.avatar} size={20} />
          <Text numberOfLines={1} className="min-w-0 flex-1">
            {bot.name}
          </Text>
        </PressRow>
      )
    case 'bot-chat': {
      const { chat } = row
      const title = chat.home
        ? t('bots.chats.home', 'Home Chat')
        : chat.title || t('bots.chats.untitled', 'New chat')
      const line = chat.lastSaid ?? chat.lastAsked
      return (
        <PressRow
          className={cn(ROW_CLASS, 'py-[11px]')}
          accessibilityLabel={title}
          onPress={() => onPick(row)}
        >
          <ChatBadgedIcon chat={{ origin: chat.home ? 'home' : 'side', live: 'idle' }} />
          <View className="min-w-0 flex-1 gap-0.5">
            <Text numberOfLines={1}>{title}</Text>
            {line ? (
              <Text variant="subhead" tone="muted" numberOfLines={1}>
                {line}
              </Text>
            ) : null}
          </View>
          {chat.lastActivityAt > 0 ? (
            <Text variant="footnote" tone="muted">
              {formatTimeAgo(chat.lastActivityAt, now, t)}
            </Text>
          ) : null}
        </PressRow>
      )
    }
    case 'bot-chats-state': {
      const text =
        row.state === 'loading'
          ? t('components.native-chat.composer.loadingBotChats', "Loading {{name}}'s chats…", {
              name: bot.name
            })
          : row.state === 'error'
            ? t('bots.chat.mentionChatsLoadFailed', "Couldn't load chats")
            : row.state === 'none'
              ? t('components.native-chat.composer.noOtherChats', 'No other chats')
              : t('components.native-chat.composer.noMatchingChats', 'No matching chats')
      return (
        <View className={ROW_CLASS}>
          <Text variant="subhead" tone="muted" className="min-w-0 flex-1">
            {text}
          </Text>
          {row.state === 'error' ? (
            <PressRow
              className="flex-row items-center gap-1 self-stretch px-1"
              hitSlop={4}
              onPress={() => onPick(row)}
            >
              <Icon icon={RotateCcw} size={16} color={colors.mutedForeground} />
              <Text variant="subhead" tone="muted">
                {t('components.native-chat.composer.retryChats', 'Retry')}
              </Text>
            </PressRow>
          ) : null}
        </View>
      )
    }
  }
}
