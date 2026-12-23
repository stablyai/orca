// Something went wrong or needs you, and here is the one fix: a tinted icon tile, a few words and one
// button. The tile carries the colour; the sentence, the raw error and other choices open on tap.
import { useState } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { ChevronRight, type LucideIcon } from 'lucide-react-native'
import { feedback, radii, type MobilePalette } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { chatMetaType, chatRowType } from '../messages/mobile-native-chat-message-styles'
import {
  CHAT_CARD_GAP,
  CHAT_CARD_INSET,
  CHAT_CARD_SLOT,
  chatCardEdge
} from './mobile-native-chat-card-layout'
import {
  MobileNativeChatCardButton,
  type MobileNativeChatCardAction
} from './MobileNativeChatCardButton'

/** Red: it failed and needs you. Amber: it waits on something outside you. Neutral: neither. */
export type MobileNativeChatStatusTone = 'red' | 'amber' | 'neutral'

/** The tile's fill and the icon's ink for a tone; nothing else on a card is coloured. */
export function mobileNativeChatToneTile(
  colors: MobilePalette,
  tone: MobileNativeChatStatusTone
): { ink: string; tile: string } {
  return tone === 'red'
    ? { ink: colors.statusRed, tile: colors.statusRedTint }
    : tone === 'amber'
      ? { ink: colors.statusAmberText, tile: colors.statusAmberTint }
      : { ink: colors.textSecondary, tile: colors.translucentFill }
}

export type MobileNativeChatStatusCardProps = {
  icon: LucideIcon
  tone: MobileNativeChatStatusTone
  title: string
  /** Two or three words under the title, e.g. "Quill is paused". */
  meta?: string | null
  action?: MobileNativeChatCardAction | null
  /** Opens the details: the full sentence, the error, more choices. */
  onPress?: () => void
  fontScale: number
  testID?: string
}

export function MobileNativeChatStatusCard({
  icon: Icon,
  tone,
  title,
  meta,
  action,
  onPress,
  fontScale,
  testID
}: MobileNativeChatStatusCardProps): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const { ink, tile } = mobileNativeChatToneTile(colors, tone)
  const [pressed, setPressed] = useState(false)
  const label = [title, meta].filter(Boolean).join(', ')
  // The card's own button lies under the action, not around it: a button inside another can't be reached.
  return (
    <View style={[styles.card, pressed && styles.pressed]} testID={testID}>
      {onPress ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={label}
          onPress={onPress}
          onPressIn={() => setPressed(true)}
          onPressOut={() => setPressed(false)}
          style={styles.opens}
        />
      ) : null}
      <View pointerEvents="none" style={[styles.tile, { backgroundColor: tile }]}>
        <Icon size={16 * Math.min(fontScale, 1.3)} strokeWidth={2.2} color={ink} />
      </View>
      <View
        pointerEvents="none"
        accessibilityElementsHidden={Boolean(onPress)}
        importantForAccessibility={onPress ? 'no-hide-descendants' : 'auto'}
        style={styles.words}
      >
        <Text numberOfLines={2} style={[styles.title, chatRowType(fontScale)]}>
          {title}
        </Text>
        {meta ? (
          <Text numberOfLines={1} style={[styles.meta, chatMetaType(fontScale)]}>
            {meta}
          </Text>
        ) : null}
      </View>
      {action ? (
        <MobileNativeChatCardButton action={action} />
      ) : onPress ? (
        <View pointerEvents="none">
          <ChevronRight size={16} strokeWidth={2} color={colors.textMuted} />
        </View>
      ) : null}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: CHAT_CARD_GAP,
    padding: CHAT_CARD_INSET,
    ...chatCardEdge(colors)
  },
  pressed: { opacity: feedback.pressedOpacity },
  opens: { ...StyleSheet.absoluteFill, borderRadius: radii.surface },
  tile: {
    width: CHAT_CARD_SLOT,
    height: CHAT_CARD_SLOT,
    borderRadius: radii.tile,
    alignItems: 'center',
    justifyContent: 'center'
  },
  words: { flex: 1, minWidth: 0 },
  title: { color: colors.textPrimary, fontWeight: '500' },
  meta: { color: colors.textSecondary }
}))
