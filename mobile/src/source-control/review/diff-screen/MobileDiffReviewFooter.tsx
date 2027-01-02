import { Pressable, View } from 'react-native'
import { ChevronLeft, ChevronRight, X, type LucideIcon } from 'lucide-react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { spacing } from '../../../theme/mobile-theme'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import { mobileDiffReviewStylesSheet } from './mobile-diff-review-screen-styles'
import { useThemedStyles } from '../../../theme/themed-styles'
import { SheetPrimaryButton } from '../../../components/sheets/SheetPrimaryButton'
import type { MobileDiffReviewSteps } from './use-mobile-diff-review-steps'

/** The review's bar; picked lines turn it into their one next step. */
export function MobileDiffReviewFooter({ steps }: { steps: MobileDiffReviewSteps }) {
  const styles = useThemedStyles(mobileDiffReviewStylesSheet)
  const insets = useSafeAreaInsets()
  const { primary, previous, next, clearSelection } = steps
  return (
    <View style={[styles.footer, { paddingBottom: insets.bottom + spacing.sm }]}>
      <View style={styles.footerRow}>
        {clearSelection ? (
          <StepButton key="clear" icon={X} {...clearSelection} />
        ) : (
          <StepButton key="previous" icon={ChevronLeft} {...previous} />
        )}
        <View style={styles.footerPrimary}>
          <SheetPrimaryButton {...primary} />
        </View>
        {clearSelection ? null : <StepButton icon={ChevronRight} {...next} />}
      </View>
    </View>
  )
}

function StepButton({
  icon: Icon,
  label,
  onPress
}: {
  icon: LucideIcon
  label: string
  onPress: () => void
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(mobileDiffReviewStylesSheet)
  return (
    <Pressable
      style={({ pressed }) => [styles.navButton, pressed && styles.buttonPressed]}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
    >
      <Icon size={20} color={colors.textPrimary} strokeWidth={2.2} />
    </Pressable>
  )
}
