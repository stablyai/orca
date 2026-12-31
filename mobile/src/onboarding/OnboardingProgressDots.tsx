import { Animated, View } from 'react-native'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useThemedStyles } from '../theme/themed-styles'
import { mobileOnboardingStylesSheet, PROGRESS_DOT } from './mobile-onboarding-styles'

const STEP = PROGRESS_DOT.size + PROGRESS_DOT.gap

/** The steps as dots under one pill, which moves with the page's own slide. */
export function OnboardingProgressDots({
  slide,
  active,
  total
}: {
  slide: Animated.Value
  active: number
  total: number
}) {
  const styles = useThemedStyles(mobileOnboardingStylesSheet)
  const t = useMobileTranslation()
  const width = STEP * (total - 1) + PROGRESS_DOT.activeWidth
  return (
    <View
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={t('app.mobileOnboarding.progress', 'Onboarding progress')}
      accessibilityValue={{
        text: t('app.mobileOnboarding.stepProgress', 'Step {{step}} of {{total}}', {
          step: active + 1,
          total
        })
      }}
      style={[styles.progress, { width, marginLeft: -width / 2 }]}
    >
      {Array.from({ length: total }, (_, index) => (
        <Animated.View
          key={index}
          style={[
            styles.progressDot,
            {
              left: index * STEP,
              // A dot still ahead stands past the pill, and slips under it as the pill arrives.
              transform: [
                {
                  translateX: slide.interpolate({
                    inputRange: [index - 1, index],
                    outputRange: [PROGRESS_DOT.activeWidth - PROGRESS_DOT.size, 0],
                    extrapolate: 'clamp'
                  })
                }
              ]
            }
          ]}
        />
      ))}
      <Animated.View
        style={[
          styles.progressDot,
          styles.progressDotActive,
          { transform: [{ translateX: Animated.multiply(slide, STEP) }] }
        ]}
      />
    </View>
  )
}
