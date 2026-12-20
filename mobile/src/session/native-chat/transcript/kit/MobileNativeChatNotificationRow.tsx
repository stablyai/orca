// Something from someone else (a worker's mail, another bot's answer, an automation run) read like a
// notification: who or what, the first line, and when.
import type { ReactNode } from 'react'
import { Pressable, Text, View } from 'react-native'
import { feedback, radii, spacing } from '../../../../theme/mobile-theme'
import {
  TRANSCRIPT_GLYPH_SLOT,
  TRANSCRIPT_TEXT_INDENT
} from '../messages/mobile-native-chat-message-styles'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'

export type MobileNativeChatNotificationRowProps = {
  /** A logo, a face or a glyph at NOTIFICATION_MARK size, in the glyph slot. */
  leading: ReactNode
  /** How many messages the row stands for, as a badge on the tile; 1 or less draws none. */
  count?: number
  title: string
  preview?: string | null
  /** A time, or a state where the time goes ("Not taken yet"). */
  trailing?: string | null
  /** Not taken yet, or waiting: the row is quieter. */
  dimmed?: boolean
  onPress?: () => void
  onLongPress?: () => void
  accessibilityLabel?: string
  fontScale: number
  testID?: string
}

export function MobileNativeChatNotificationRow({
  leading,
  count = 0,
  title,
  preview,
  trailing,
  dimmed = false,
  onPress,
  onLongPress,
  accessibilityLabel,
  fontScale,
  testID
}: MobileNativeChatNotificationRowProps): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  return (
    <Pressable
      accessibilityRole={onPress ? 'button' : undefined}
      accessibilityLabel={
        accessibilityLabel ?? [title, preview, trailing].filter(Boolean).join(', ')
      }
      disabled={!onPress && !onLongPress}
      onPress={onPress}
      onLongPress={onLongPress}
      style={({ pressed }) => [
        styles.row,
        dimmed && styles.dimmed,
        pressed && onPress && styles.pressed
      ]}
      testID={testID}
    >
      <View style={styles.tile}>
        {leading}
        {count > 1 ? (
          <View style={styles.badge}>
            <Text style={styles.badgeText}>{count > 99 ? '99+' : count}</Text>
          </View>
        ) : null}
      </View>
      <View style={styles.words}>
        <View style={styles.top}>
          <Text
            numberOfLines={1}
            style={[styles.title, { fontSize: 15 * fontScale, lineHeight: 20 * fontScale }]}
          >
            {title}
          </Text>
          {trailing ? (
            <Text
              style={[styles.trailing, { fontSize: 13 * fontScale, lineHeight: 18 * fontScale }]}
            >
              {trailing}
            </Text>
          ) : null}
        </View>
        {preview ? (
          <Text
            numberOfLines={1}
            style={[styles.preview, { fontSize: 14 * fontScale, lineHeight: 19 * fontScale }]}
          >
            {preview}
          </Text>
        ) : null}
      </View>
    </Pressable>
  )
}

/** What a row's leading logo, face or glyph is drawn at, inside the transcript's glyph slot. */
export const NOTIFICATION_MARK = 16

const stylesSheet = themedStyleSheet((colors) => ({
  row: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    // The words start on the transcript's text column, as every other row's do.
    gap: TRANSCRIPT_TEXT_INDENT - TRANSCRIPT_GLYPH_SLOT,
    paddingVertical: spacing.xsm
  },
  dimmed: { opacity: 0.6 },
  pressed: { opacity: feedback.pressedOpacity },
  // The glyph slot, centred on the title's first line.
  tile: {
    width: TRANSCRIPT_GLYPH_SLOT,
    height: 20,
    alignItems: 'center',
    justifyContent: 'center'
  },
  badge: {
    position: 'absolute',
    right: -8,
    bottom: -3,
    minWidth: 14,
    height: 14,
    paddingHorizontal: 3,
    borderRadius: radii.pill,
    backgroundColor: colors.textSecondary,
    alignItems: 'center',
    justifyContent: 'center'
  },
  badgeText: { color: colors.bgBase, fontSize: 9, lineHeight: 14, fontWeight: '700' },
  words: { flex: 1, minWidth: 0 },
  top: { flexDirection: 'row', alignItems: 'baseline', gap: spacing.sm },
  title: { flex: 1, minWidth: 0, color: colors.textPrimary, fontWeight: '500' },
  trailing: { color: colors.textMuted },
  preview: { color: colors.textSecondary }
}))
