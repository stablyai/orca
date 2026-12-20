// Something went wrong or needs you, and here is the one fix: a tinted icon tile, a few words and one
// button. The tile carries the colour; the sentence, the raw error and other choices open on tap.
import { Pressable, Text, View } from 'react-native'
import { ChevronRight, type LucideIcon } from 'lucide-react-native'
import { MobilePendingButton } from '../../../../components/controls/MobilePendingButton'
import { feedback, radii, spacing } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'

/** Red: it failed and needs you. Amber: it waits on something outside you. Neutral: neither. */
export type MobileNativeChatStatusTone = 'red' | 'amber' | 'neutral'

export type MobileNativeChatStatusCardProps = {
  icon: LucideIcon
  tone: MobileNativeChatStatusTone
  title: string
  /** Two or three words under the title, e.g. "Quill is paused". */
  meta?: string | null
  action?: { label: string; icon?: LucideIcon; onPress: () => void; pending?: boolean } | null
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
  const ink =
    tone === 'red'
      ? colors.statusRed
      : tone === 'amber'
        ? colors.statusAmberText
        : colors.textSecondary
  const tile =
    tone === 'red'
      ? colors.statusRedTint
      : tone === 'amber'
        ? colors.statusAmberTint
        : colors.translucentFill
  const ActionIcon = action?.icon
  return (
    <Pressable
      accessibilityRole={onPress ? 'button' : undefined}
      accessibilityLabel={[title, meta].filter(Boolean).join(', ')}
      disabled={!onPress}
      onPress={onPress}
      style={({ pressed }) => [styles.card, pressed && onPress && styles.pressed]}
      testID={testID}
    >
      <View style={[styles.tile, { backgroundColor: tile }]}>
        <Icon size={16 * Math.min(fontScale, 1.3)} strokeWidth={2.2} color={ink} />
      </View>
      <View style={styles.words}>
        <Text
          numberOfLines={1}
          style={[styles.title, { fontSize: 15 * fontScale, lineHeight: 20 * fontScale }]}
        >
          {title}
        </Text>
        {meta ? (
          <Text
            numberOfLines={1}
            style={[styles.meta, { fontSize: 13 * fontScale, lineHeight: 17 * fontScale }]}
          >
            {meta}
          </Text>
        ) : null}
      </View>
      {action ? (
        <MobilePendingButton
          label={action.label}
          pending={action.pending}
          onPress={action.onPress}
          icon={
            ActionIcon ? (
              <ActionIcon size={14} strokeWidth={2.4} color={colors.textPrimary} />
            ) : undefined
          }
          style={styles.button}
          labelStyle={styles.buttonLabel}
          spinnerColor={colors.textPrimary}
        />
      ) : onPress ? (
        <ChevronRight size={16} strokeWidth={2} color={colors.textMuted} />
      ) : null}
    </Pressable>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm + 2,
    minHeight: 52,
    paddingVertical: spacing.sm,
    paddingLeft: 10,
    paddingRight: spacing.sm,
    borderRadius: radii.surface,
    backgroundColor: colors.bgRaised,
    borderWidth: 0.5,
    borderColor: colors.borderSubtle
  },
  pressed: { opacity: feedback.pressedOpacity },
  tile: {
    width: 30,
    height: 30,
    borderRadius: radii.tile,
    alignItems: 'center',
    justifyContent: 'center'
  },
  words: { flex: 1, minWidth: 0 },
  title: { color: colors.textPrimary, fontWeight: '500' },
  meta: { color: colors.textMuted },
  button: {
    height: 32,
    paddingHorizontal: 14,
    borderRadius: radii.control,
    backgroundColor: colors.translucentFill,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.xsm
  },
  buttonLabel: { color: colors.textPrimary, fontSize: 14, fontWeight: '600' }
}))
