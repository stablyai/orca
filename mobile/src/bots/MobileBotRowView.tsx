import type React from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import type { BotSearchRange } from '../../../src/shared/bots/bot-sidebar-search'
import { pressFeedbackStyle } from '../components/controls/press-feedback'
import { markdownPreviewLine } from '../components/markdown/parsing/markdown-preview-line'
import { MotionView } from '../components/motion/css-transition'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useReduceMotion } from '../platform/accessibility/use-reduced-motion'
import { spacing, type } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { BOT_LANE } from './BotFace'
import { BoldMatches } from './MobileBotPreviewMatches'
import { useMobileBotRowPin } from './use-mobile-bot-row-pin'

/** The Bots list's row, a bot's or a group's: picture, name, then its newest line and how long ago. */
export function MobileBotRowView({
  avatar,
  title,
  unread,
  preview,
  accessibilityContext,
  previewBold,
  strong = unread,
  more = null,
  previewLeading = null,
  age,
  active = false,
  dimmed = false,
  divider = false,
  disabled = false,
  onPress,
  onLongPress,
  titleTrailing = null,
  titleMark: givenTitleMark = null,
  pinned = false,
  accessibilityAction
}: {
  avatar: React.ReactNode
  title: string
  unread: boolean
  preview: string
  /** Extra non-preview text (e.g. server pill and offline status) included in the accessible name. */
  accessibilityContext?: string
  /** Search's matched words in the preview, drawn bold. */
  previewBold?: readonly BotSearchRange[]
  /** It asks or finished unread: its name stands out a little. */
  strong?: boolean
  /** After the line: how many more asks it has ("+2"). */
  more?: string | null
  /** Drawn before the preview, e.g. a server bot's computer. */
  previewLeading?: React.ReactNode
  age: string | React.ReactElement | null
  active?: boolean
  dimmed?: boolean
  /** A hairline above it, from its text's edge: the Bots list's rows draw their own, since a
   *  bot's chats and lines under it have none. */
  divider?: boolean
  disabled?: boolean
  onPress: () => void
  onLongPress?: () => void
  titleTrailing?: React.ReactNode
  /** Right after the title, e.g. a shared agent's people mark. */
  titleMark?: React.ReactNode
  /** Pinned atop the Bots list: a pin by the title, as the desktop's mark, and said in its label. */
  pinned?: boolean
  /** A control inside the row offered as a screen reader action on the row itself. */
  accessibilityAction?: { label: string; run: () => void; expanded: boolean }
}) {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const reduceMotion = useReduceMotion()
  const t = useMobileTranslation()
  const { titleMark, spokenTitle } = useMobileBotRowPin(pinned, title, givenTitleMark)
  // A match's bold ranges count into the text as sent, so a search result keeps it.
  const line = previewBold ? preview : markdownPreviewLine(preview)
  // Outside the press's own redraw, which only washes the row.
  const details = (
    <View style={styles.main}>
      <View style={styles.titleRow}>
        <Text
          numberOfLines={1}
          style={[
            styles.title,
            titleMark ? styles.titleMarked : null,
            strong && styles.strong,
            dimmed && styles.titleDimmed
          ]}
        >
          {title}
        </Text>
        {titleMark ? (
          <>
            {titleMark}
            <View style={styles.fill} />
          </>
        ) : null}
        {titleTrailing}
      </View>
      <View style={styles.activity}>
        {previewLeading}
        <Text numberOfLines={1} style={styles.preview}>
          {previewBold ? <BoldMatches text={line} ranges={previewBold} /> : line}
        </Text>
        {more ? <Text style={styles.more}>{more}</Text> : null}
        <View style={styles.fill} />
        {age ? <Text style={styles.age}>{age}</Text> : null}
      </View>
    </View>
  )
  return (
    <Pressable
      onPress={onPress}
      onLongPress={onLongPress}
      delayLongPress={400}
      disabled={disabled}
      accessibilityActions={
        accessibilityAction ? [{ name: 'rowAction', label: accessibilityAction.label }] : undefined
      }
      onAccessibilityAction={
        accessibilityAction
          ? (event) => {
              if (event.nativeEvent.actionName === 'rowAction') {
                accessibilityAction.run()
              }
            }
          : undefined
      }
      accessibilityState={
        accessibilityAction ? { expanded: accessibilityAction.expanded } : undefined
      }
      accessibilityRole="button"
      accessibilityLabel={[
        spokenTitle,
        accessibilityContext,
        line,
        more,
        unread ? t('bots.chats.unread', 'Unread') : ''
      ]
        .filter(Boolean)
        .join(', ')}
      style={active ? styles.active : undefined}
    >
      {({ pressed }) => (
        <MotionView
          style={[
            styles.row,
            pressFeedbackStyle('row', pressed, { fill: colors.translucentFill, reduceMotion })
          ]}
        >
          {divider ? <View style={styles.divider} /> : null}
          <View style={styles.avatar}>{avatar}</View>
          {details}
        </MotionView>
      )}
    </Pressable>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    minHeight: 62
  },
  avatar: { position: 'relative', flexShrink: 0 },
  divider: {
    position: 'absolute',
    top: 0,
    right: 0,
    // The title's edge: the row's padding, the face's lane and its gap.
    left: spacing.lg + BOT_LANE + spacing.md,
    height: StyleSheet.hairlineWidth,
    backgroundColor: colors.separator
  },
  main: { flex: 1, minWidth: 0 },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  // 400 at rest, 500 when it asks or finished unread, as every Simple row.
  title: { ...type.rowTitle, flex: 1, fontWeight: '400', color: colors.textPrimary },
  titleMarked: { flexGrow: 0, flexShrink: 1, flexBasis: 'auto' },
  fill: { flex: 1 },
  strong: { fontWeight: '500' },
  // Paused or offline: greyer text at full opacity, the line naming the state.
  titleDimmed: { color: colors.textSecondary },
  activity: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, marginTop: spacing.xxs },
  preview: { ...type.rowSubtitle, flexShrink: 1, maxWidth: '80%', color: colors.textMuted },
  more: { ...type.rowSubtitle, flexShrink: 0, color: colors.textMuted },
  age: { ...type.meta, color: colors.textMuted },
  active: { backgroundColor: colors.bgPanel }
}))
