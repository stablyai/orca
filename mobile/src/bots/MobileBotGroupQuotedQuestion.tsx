import { Pressable, Text, View } from 'react-native'
import {
  editedQuestion,
  questionPostId,
  type BotGroupQuestion
} from '../../../src/shared/bots/groups/bot-group-room-order'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import {
  chatMetaType,
  TRANSCRIPT_GLYPH_SLOT,
  TRANSCRIPT_TEXT_INDENT
} from '../session/native-chat/transcript/messages/mobile-native-chat-message-styles'
import { layout, pressedStyle, radii, spacing } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { MobileBotAvatar } from './avatars/MobileBotAvatar'
import { MobileOwnerAvatar } from './avatars/MobileOwnerAvatar'
import { mobileBotAvatarSource, type MobileBotAvatarSource } from './host-bot-row-facts'
import { useMobileBotGroupPostMark } from './use-mobile-bot-group-marks'

export type MobileBotGroupFaces = readonly { id: string; avatar: MobileBotAvatarSource }[]

const LINE = 20

/** What a late answer replies to, tied to the picture of the member below; a tap goes there. */
export function MobileBotGroupQuotedQuestion({
  question,
  faces,
  fontScale,
  onOpen
}: {
  question: BotGroupQuestion
  faces: MobileBotGroupFaces
  fontScale: number
  onOpen: (messageId: string) => void
}) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const postId = questionPostId(question)
  const edit = useMobileBotGroupPostMark(postId)?.edit?.text
  const { text: quote, from, imageCount } = editedQuestion(question, edit)
  const text = imageCount
    ? t('chat.nativeChatProse.imageCount', '{{count}} images', { count: imageCount })
    : quote
  const name = from?.name ?? t('bots.items.activity.you', 'You')
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t(
        'bots.items.activity.replyingTo',
        'Replying to: {{question}}. Go to the question',
        { question: `${name}: ${text}` }
      )}
      hitSlop={{ top: spacing.md }}
      onPress={() => onOpen(postId)}
      style={({ pressed }) => [styles.row, pressed && pressedStyle]}
    >
      <View style={styles.line} />
      {from ? (
        <MobileBotAvatar
          avatar={
            faces.find((face) => face.id === from.id)?.avatar ??
            mobileBotAvatarSource({ name: from.name, avatar: null })
          }
          size={TRANSCRIPT_GLYPH_SLOT}
          circular
        />
      ) : (
        <MobileOwnerAvatar size={TRANSCRIPT_GLYPH_SLOT} />
      )}
      <Text style={[styles.name, chatMetaType(fontScale)]} numberOfLines={1}>
        {name}
      </Text>
      <Text style={[styles.text, chatMetaType(fontScale)]} numberOfLines={1}>
        {text}
      </Text>
    </Pressable>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xsm,
    minHeight: LINE,
    // Over the target of the status line below, which reaches up into this one.
    zIndex: 1,
    paddingLeft: layout.screenInset + TRANSCRIPT_TEXT_INDENT,
    paddingRight: layout.screenInset,
    // The status line below keeps 8 pt over its picture, and the turn a gap over that line.
    marginBottom: -spacing.md
  },
  // From over the middle of the picture below to just before the small one.
  line: {
    position: 'absolute',
    left: layout.screenInset + TRANSCRIPT_GLYPH_SLOT / 2,
    top: LINE / 2,
    bottom: -2,
    width: TRANSCRIPT_TEXT_INDENT - TRANSCRIPT_GLYPH_SLOT / 2 - spacing.xs,
    borderTopWidth: 1,
    borderLeftWidth: 1,
    borderTopLeftRadius: radii.control,
    borderColor: colors.textMuted,
    opacity: 0.5
  },
  text: { flex: 1, color: colors.textMuted },
  name: { maxWidth: '50%', fontWeight: '500', color: colors.textMuted }
}))
