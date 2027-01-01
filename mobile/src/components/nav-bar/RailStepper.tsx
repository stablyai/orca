import { Text } from 'react-native'
import { ChevronDown, ChevronUp } from 'lucide-react-native'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useCappedType } from '../../theme/use-capped-type'
import { asNavBarButton, NavBarButton, NavBarButtonGroup } from './NavBarButton'

type Step = { label: string; onPress: () => void; disabled?: boolean }
type Place = { position: number; count: number }

/** One at a time through a list, in the side strip: up, "2 of 3", down. */
export function RailStepper({
  previous,
  next,
  place
}: {
  previous: Step
  next: Step
  place: Place
}) {
  return (
    <NavBarButtonGroup rail>
      <NavBarButton
        icon={ChevronUp}
        accessibilityLabel={previous.label}
        onPress={previous.onPress}
        disabled={previous.disabled}
      />
      <StepperPlace {...place} />
      <NavBarButton
        icon={ChevronDown}
        accessibilityLabel={next.label}
        onPress={next.onPress}
        disabled={next.disabled}
      />
    </NavBarButtonGroup>
  )
}

const POSITION = '\u0000'

function StepperPlace({ position, count }: Place) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const [before, after] = t('chat.ask.previewPosition', '{{current}} of {{total}}', {
    current: POSITION,
    total: count
  }).split(POSITION)
  return (
    <Text style={[styles.place, useCappedType(type.meta, 1.2)]}>
      {before}
      <Text style={styles.position}>{position}</Text>
      {after}
    </Text>
  )
}
// Shares the capsule of the buttons around it.
asNavBarButton(StepperPlace)

const stylesSheet = themedStyleSheet((colors) => ({
  // A long count wraps, as the strip's buttons leave it no more width.
  place: {
    ...type.meta,
    maxWidth: 44,
    paddingVertical: spacing.xs,
    textAlign: 'center',
    color: colors.textSecondary
  },
  position: { color: colors.textPrimary, fontWeight: '600' }
}))
