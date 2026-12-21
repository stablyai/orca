// The `@` list's bot rows, as the desktop's: a bot with "Chats ›", and one level down "‹ Bot" over its chats.
import { Pressable, Text, View } from 'react-native'
import { ChevronLeft, ChevronRight, RotateCcw, Server } from 'lucide-react-native'
import { deriveBotMentionHostBadge } from '../../../../../../src/shared/bots/bot-mention-targets'
import { MobileBotAvatar } from '../../../../bots/MobileBotAvatar'
import { ChatBadgedIcon } from '../../../../bots/MobileBotChatLeading'
import { useNow } from '../../../../hooks/use-now'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { spacing, type } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { formatTimeAgo } from '../../../../worktree/agent-lineage/agent-row-display'
import type { ComposerMenuRow, MentionBotRow } from './MobileNativeChatComposerMenu'

type BotRow = Extract<MentionBotRow, { kind: 'bot' }>

export function MobileNativeChatComposerBotRow({
  row,
  onPick,
  onOpenChats
}: {
  row: MentionBotRow
  onPick: (row: ComposerMenuRow) => void
  onOpenChats?: (row: BotRow) => void
}): React.JSX.Element {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const { bot } = row
  switch (row.kind) {
    case 'bot': {
      const badge = deriveBotMentionHostBadge({
        isRemoteHost: Boolean(bot.server || bot.client),
        hostLabel: bot.hostLabel,
        hostOffline: bot.hostOffline
      })
      const statusLabel = bot.paused
        ? t('bots.chat.mentionPaused', 'Paused')
        : badge?.offline
          ? t('bots.list.offline', 'Offline')
          : null
      const ownNote =
        !bot.paused && bot.own ? t('bots.chat.mentionOwnChats', 'Your other chats') : null
      const a11y = [
        bot.name,
        badge?.offline
          ? t('chat.hostOutage.offline', '{{hostName}} is offline', { hostName: badge.label })
          : badge?.label,
        bot.paused ? statusLabel : ownNote
      ]
        .filter(Boolean)
        .join(', ')
      return (
        <View style={styles.row}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={a11y}
            accessibilityState={{ disabled: bot.paused }}
            disabled={bot.paused}
            style={({ pressed }) => [styles.main, pressed && styles.pressed]}
            onPress={() => onPick(row)}
          >
            <MobileBotAvatar avatar={bot.avatar} size={20} />
            <View style={[styles.titleRow, (bot.paused || badge?.offline) && styles.dimmed]}>
              <Text style={[styles.name, styles.shrink]} numberOfLines={1}>
                {bot.name}
              </Text>
              {badge ? (
                <View style={styles.hostBadge}>
                  <Server size={12} color={colors.textMuted} strokeWidth={2} />
                  <Text style={[styles.muted, styles.shrink]} numberOfLines={1}>
                    {badge.label}
                  </Text>
                </View>
              ) : null}
              {ownNote ? (
                <Text style={[styles.muted, styles.shrink]} numberOfLines={1}>
                  {ownNote}
                </Text>
              ) : null}
            </View>
            {statusLabel ? (
              <Text style={styles.muted} numberOfLines={1}>
                {statusLabel}
              </Text>
            ) : null}
          </Pressable>
          {row.chats && onOpenChats ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`${bot.name}, ${t('components.native-chat.composer.botChats', 'Chats')}`}
              hitSlop={4}
              style={({ pressed }) => [styles.chats, pressed && styles.pressed]}
              onPress={() => onOpenChats(row)}
            >
              <Text style={styles.muted}>
                {t('components.native-chat.composer.botChats', 'Chats')}
              </Text>
              <ChevronRight size={14} color={colors.textMuted} strokeWidth={2} />
            </Pressable>
          ) : null}
        </View>
      )
    }
    case 'bot-back':
      return (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('components.native-chat.composer.backToBots', 'Back to bots')}
          style={({ pressed }) => [styles.row, styles.main, pressed && styles.pressed]}
          onPress={() => onPick(row)}
        >
          <ChevronLeft size={16} color={colors.textSecondary} strokeWidth={2} />
          <MobileBotAvatar avatar={bot.avatar} size={20} />
          <Text style={[styles.name, styles.body]} numberOfLines={1}>
            {bot.name}
          </Text>
        </Pressable>
      )
    case 'bot-chat':
      return <BotChatMenuRow row={row} onPick={onPick} />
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
        <View style={styles.row}>
          <Text style={[styles.muted, styles.body]}>{text}</Text>
          {row.state === 'error' ? (
            <Pressable
              accessibilityRole="button"
              hitSlop={4}
              style={({ pressed }) => [styles.chats, pressed && styles.pressed]}
              onPress={() => onPick(row)}
            >
              <RotateCcw size={13} color={colors.textSecondary} strokeWidth={2} />
              <Text style={styles.retry}>
                {t('components.native-chat.composer.retryChats', 'Retry')}
              </Text>
            </Pressable>
          ) : null}
        </View>
      )
    }
  }
}

function BotChatMenuRow({
  row,
  onPick
}: {
  row: Extract<MentionBotRow, { kind: 'bot-chat' }>
  onPick: (row: ComposerMenuRow) => void
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const now = useNow(30_000, true)
  const { chat } = row
  const title = chat.home
    ? t('bots.chats.home', 'Home Chat')
    : chat.title || t('bots.chats.untitled', 'New chat')
  const line = chat.lastSaid ?? chat.lastAsked
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={title}
      style={({ pressed }) => [styles.row, styles.main, pressed && styles.pressed]}
      onPress={() => onPick(row)}
    >
      <ChatBadgedIcon chat={{ origin: chat.home ? 'home' : 'side', live: 'idle' }} />
      <View style={styles.body}>
        <Text style={styles.name} numberOfLines={1}>
          {title}
        </Text>
        {line ? (
          <Text style={styles.muted} numberOfLines={1}>
            {line}
          </Text>
        ) : null}
      </View>
      {chat.lastActivityAt > 0 ? (
        <Text style={styles.muted}>{formatTimeAgo(chat.lastActivityAt, now, t)}</Text>
      ) : null}
    </Pressable>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: spacing.lg,
    minHeight: 44
  },
  main: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    alignSelf: 'stretch',
    paddingVertical: spacing.sm
  },
  pressed: {
    backgroundColor: colors.translucentFill
  },
  dimmed: {
    opacity: 0.5
  },
  body: {
    flex: 1,
    minWidth: 0,
    gap: 2
  },
  titleRow: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 6 },
  name: { ...type.rowTitle, color: colors.textPrimary },
  hostBadge: { flexDirection: 'row', alignItems: 'center', gap: 4, maxWidth: '40%', minWidth: 0 },
  shrink: { flexShrink: 1, minWidth: 0 },
  muted: {
    ...type.rowSubtitle,
    color: colors.textMuted
  },
  chats: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    alignSelf: 'stretch',
    paddingHorizontal: spacing.xs
  },
  retry: {
    ...type.rowSubtitle,
    color: colors.textSecondary
  }
}))
