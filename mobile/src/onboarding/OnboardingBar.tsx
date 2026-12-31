import { useMemo } from 'react'
import { Animated, Text, View } from 'react-native'
import { ChevronLeft } from 'lucide-react-native'
import { OrcaLogo } from '../components/icons/OrcaLogo'
import { NavBarButton } from '../components/nav-bar/NavBarButton'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useThemedStyles } from '../theme/themed-styles'
import { mobileOnboardingStylesSheet } from './mobile-onboarding-styles'
import { OnboardingProgressDots } from './OnboardingProgressDots'

/** The bar over the questions: the brand on the first, which gives way to Back after it. */
export function OnboardingBar({
  slide,
  active,
  total,
  onBack
}: {
  /** Where the pages are, in steps. */
  slide: Animated.Value
  active: number
  total: number
  onBack: () => void
}) {
  const styles = useThemedStyles(mobileOnboardingStylesSheet)
  const t = useMobileTranslation()
  const { backOpacity, brandOpacity } = useMemo(() => {
    const fade = (outputRange: number[]) =>
      slide.interpolate({ inputRange: [0, 1], outputRange, extrapolate: 'clamp' })
    return { backOpacity: fade([0, 1]), brandOpacity: fade([1, 0]) }
  }, [slide])
  return (
    <View style={styles.bar}>
      <Animated.View style={[styles.brand, { opacity: brandOpacity }]}>
        <OrcaLogo size={22} />
        <Text style={styles.brandName}>Orca</Text>
      </Animated.View>
      {total > 1 ? <OnboardingProgressDots slide={slide} active={active} total={total} /> : null}
      <Animated.View
        style={[styles.back, { opacity: backOpacity }]}
        pointerEvents={active > 0 ? 'auto' : 'none'}
        accessibilityElementsHidden={active === 0}
        importantForAccessibility={active > 0 ? 'auto' : 'no-hide-descendants'}
      >
        <NavBarButton
          icon={ChevronLeft}
          accessibilityLabel={t('common.back', 'Back')}
          onPress={onBack}
        />
      </Animated.View>
    </View>
  )
}
