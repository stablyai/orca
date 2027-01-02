import { Pressable, Text, View } from 'react-native'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { pressedStyle, radii, spacing, type, typography } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { scaledType } from '../messages/mobile-native-chat-message-styles'

/** Pinned under a subagent's header while another agent's prompt waits: who, and Show to reach it. */
export function MobileNativeChatSubagentNeedsYouLine({
  label,
  onShow,
  fontScale
}: {
  /** The waiting subagent's name; null for the main agent. */
  label: string | null
  /** Absent when the drawer cannot open the waiting subagent, so the line has no Show. */
  onShow?: () => void
  fontScale: number
}): React.JSX.Element {
  const styles = useThemedStyles(stylesLine)
  const t = useMobileTranslation()
  return (
    <View style={styles.wrap} accessibilityLiveRegion="polite" testID="subagent-needs-you">
      <View style={styles.line}>
        <Text
          style={[styles.text, scaledType(typography.metaSize, fontScale, 4)]}
          numberOfLines={1}
        >
          {label === null
            ? t('chat.subagentGroup.mainNeedsYou', 'Main agent needs you')
            : t('chat.subagentGroup.agentNeedsYou', '{{name}} needs you', { name: label })}
        </Text>
        {onShow ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={
              label === null
                ? t('chat.subagentGroup.showMain', 'Show main agent')
                : t('chat.subagentGroup.showNamed', 'Show {{name}}', { name: label })
            }
            onPress={onShow}
            style={({ pressed }) => [styles.show, pressed && pressedStyle]}
          >
            <Text style={[styles.showText, scaledType(type.buttonCompact.fontSize, fontScale, 5)]}>
              {t('chat.subagentGroup.show', 'Show')}
            </Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  )
}

const stylesLine = themedStyleSheet((colors) => ({
  // Paints over the rows it pins over, as desktop's sticky line does.
  wrap: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    backgroundColor: colors.chatCanvas
  },
  line: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    minHeight: 44,
    paddingLeft: spacing.md,
    paddingRight: spacing.xs,
    borderWidth: 1,
    borderColor: colors.statusAmber,
    borderRadius: radii.control
  },
  text: {
    flex: 1,
    minWidth: 0,
    color: colors.textPrimary
  },
  show: {
    minWidth: 44,
    minHeight: 44,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: spacing.md,
    borderWidth: 1,
    borderColor: colors.inputBorder,
    borderRadius: radii.control
  },
  showText: {
    fontWeight: type.buttonCompact.fontWeight,
    color: colors.textPrimary
  }
}))
