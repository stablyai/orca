import { useContext, useMemo } from 'react'
import { Pressable, Text, View } from 'react-native'
import type { BotGroupMessage } from '../../../src/shared/bots/groups/bot-group'
import type { NativeChatMessage } from '../../../src/shared/native-chat/native-chat-types'
import { Ellipsis, MessageSquare } from 'lucide-react-native'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { MobileNativeChatMessage } from '../session/native-chat/transcript/messages/MobileNativeChatMessage'
import { MobileNativeChatMessageTime } from '../session/native-chat/transcript/messages/MobileNativeChatMessageTime'
import {
  scaledType,
  stylesSheet as messageStylesSheet
} from '../session/native-chat/transcript/messages/mobile-native-chat-message-styles'
import { spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { groupStylesSheet } from './mobile-bot-group-styles'
import {
  MobileBotGroupMarksContext,
  useMobileBotGroupPostMark,
  type MobileBotGroupPostMenu
} from './use-mobile-bot-group-marks'

/** The "…" on a post's time line. */
export function MobileBotGroupPostMenuButton({
  postId,
  editText,
  opensThread
}: MobileBotGroupPostMenu) {
  const styles = useThemedStyles(groupStylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const openMenu = useContext(MobileBotGroupMarksContext)?.openMenu
  return openMenu ? (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t('bots.groups.post.menu', 'Message actions')}
      hitSlop={10}
      onPress={() =>
        openMenu({ postId, opensThread, ...(editText === undefined ? {} : { editText }) })
      }
      style={({ pressed }) => [styles.metaButton, pressed && styles.metaPressed]}
    >
      <Ellipsis size={14} color={colors.textMuted} />
    </Pressable>
  ) : null
}

/** A post's reactions, each a tap to add or take back yours, and whether it was edited. */
export function MobileBotGroupPostMarks({
  postId,
  alignEnd = false,
  fontScale
}: {
  postId: string
  alignEnd?: boolean
  fontScale: number
}) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const marks = useContext(MobileBotGroupMarksContext)
  const mark = useMobileBotGroupPostMark(postId)
  const replies = mark?.thread?.replies ?? 0
  if (!marks || !mark || (mark.reactions.length === 0 && !mark.edit && replies === 0)) {
    return null
  }
  const text = scaledType(typography.metaSize, fontScale, 4)
  return (
    <View style={[styles.marks, alignEnd && styles.end]}>
      {replies > 0 ? (
        <Pressable
          accessibilityRole="button"
          hitSlop={6}
          onPress={() => marks.openThread?.(postId)}
          style={[styles.chip, styles.thread]}
        >
          <MessageSquare size={12} color={colors.textSecondary} />
          <Text style={[styles.text, text]}>
            {t('bots.groups.post.replies', '{{count}} replies', {
              count: replies,
              defaultValue_one: '{{count}} reply'
            })}
          </Text>
        </Pressable>
      ) : null}
      {mark.reactions.map(({ emoji, by }) => {
        const mine = by.some((actor) => actor.id === null)
        return (
          <Pressable
            key={emoji}
            accessibilityRole="button"
            accessibilityState={{ selected: mine }}
            accessibilityLabel={`${emoji} ${by.length}`}
            hitSlop={6}
            onPress={() => marks.react(postId, emoji)}
            style={[styles.chip, mine && styles.mine]}
          >
            <Text style={[styles.text, text]}>{`${emoji} ${by.length}`}</Text>
          </Pressable>
        )
      })}
      {mark.edit ? (
        <Text style={[styles.text, text]}>{t('bots.groups.post.edited', 'Edited')}</Text>
      ) : null}
    </View>
  )
}

/** A bot's own post, sent outside any reply. */
export function MobileBotGroupPostedRow({
  message,
  fontScale
}: {
  message: BotGroupMessage
  fontScale: number
}) {
  const styles = useThemedStyles(stylesSheet)
  const messageStyles = useThemedStyles(messageStylesSheet)
  const edit = useMobileBotGroupPostMark(message.id)?.edit?.text
  const row = useMemo<NativeChatMessage>(
    () => ({
      id: message.id,
      role: 'assistant',
      blocks: [{ type: 'text', text: edit ?? message.text }],
      timestamp: message.createdAt,
      source: 'transcript'
    }),
    [message.id, message.text, message.createdAt, edit]
  )
  return (
    <View style={styles.posted}>
      <Text style={[styles.name, scaledType(typography.metaSize, fontScale, 4)]}>
        {message.author.kind === 'bot' ? message.author.name : ''}
      </Text>
      <MobileNativeChatMessage message={row} fontScale={fontScale} withoutMeta />
      <View style={[messageStyles.meta, styles.time]}>
        <MobileNativeChatMessageTime timestamp={message.createdAt} fontScale={fontScale} />
        <MobileBotGroupPostMenuButton postId={message.id} />
      </View>
      <MobileBotGroupPostMarks postId={message.id} fontScale={fontScale} />
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  marks: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.xs
  },
  end: { justifyContent: 'flex-end' },
  chip: {
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    borderRadius: 999,
    paddingHorizontal: spacing.sm,
    paddingVertical: 2
  },
  thread: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  mine: { backgroundColor: colors.bgRaised },
  text: { color: colors.textSecondary },
  posted: { paddingTop: spacing.lg },
  name: { color: colors.textPrimary, paddingHorizontal: spacing.lg },
  time: { paddingHorizontal: spacing.lg }
}))
