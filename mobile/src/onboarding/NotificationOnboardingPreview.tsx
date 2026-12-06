import { useEffect, useRef } from 'react'
import { Animated, Easing } from 'react-native'
import { OrcaLogo } from '../components/icons/OrcaLogo'
import type { Translate } from '../i18n/mobile-i18n'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { Text } from '../ui/components/Text'
import { View } from '../ui/primitives'
import { useReducedMotionEnabled } from '../platform/accessibility/use-reduced-motion'

function sampleNotifications(t: Translate) {
  return [
    {
      title: t('onboarding.notificationOnboardingPreview.codexFinished', 'Codex finished'),
      body: t('onboarding.notificationOnboardingPreview.testsPassing', 'Tests are passing.')
    },
    {
      title: t('onboarding.notificationOnboardingPreview.claudeNeedsInput', 'Claude needs input'),
      body: t('onboarding.notificationOnboardingPreview.waitingOnYou', 'Waiting on you.')
    }
  ] as const
}

const ENTER_MS = 676
const EXIT_MS = 416
const STAGGER_MS = 546
const HOLD_MS = 2860
const GAP_MS = 624
const SLIDE_FROM_Y = -22

type Props = {
  active: boolean
}

/** Decorative banners; the surrounding copy is the accessible explanation. */
export function NotificationOnboardingPreview({ active }: Props) {
  const t = useMobileTranslation()
  const notifications = sampleNotifications(t)
  const reduceMotion = useReducedMotionEnabled()
  const first = useRef(new Animated.Value(0)).current
  const second = useRef(new Animated.Value(0)).current

  useEffect(() => {
    if (!active || reduceMotion === null) {
      first.setValue(0)
      second.setValue(0)
      return
    }
    if (reduceMotion) {
      first.setValue(1)
      second.setValue(1)
      return
    }

    const enter = (value: Animated.Value) =>
      Animated.timing(value, {
        toValue: 1,
        duration: ENTER_MS,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true
      })
    const leave = (value: Animated.Value) =>
      Animated.timing(value, {
        toValue: 0,
        duration: EXIT_MS,
        easing: Easing.in(Easing.cubic),
        useNativeDriver: true
      })
    const loop = Animated.loop(
      Animated.sequence([
        enter(first),
        Animated.delay(STAGGER_MS),
        enter(second),
        Animated.delay(HOLD_MS),
        Animated.parallel([leave(first), leave(second)]),
        Animated.delay(GAP_MS)
      ])
    )
    loop.start()
    return () => loop.stop()
  }, [active, first, reduceMotion, second])

  return (
    <View
      accessible={false}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      pointerEvents="none"
      testID="notification-onboarding-preview"
      className="mb-10 w-full max-w-[320px] gap-2"
    >
      <Animated.View style={bannerMotion(first)}>
        <SampleBanner notification={notifications[0]} />
      </Animated.View>
      <Animated.View style={bannerMotion(second)}>
        <SampleBanner notification={notifications[1]} />
      </Animated.View>
    </View>
  )
}

function SampleBanner({
  notification
}: {
  notification: ReturnType<typeof sampleNotifications>[number]
}) {
  const t = useMobileTranslation()
  return (
    <View className="flex-row items-center gap-3 rounded-lg border border-separator bg-card p-3">
      <View className="size-8 items-center justify-center rounded-md bg-fill">
        <OrcaLogo size={14} />
      </View>
      <View className="min-w-0 flex-1">
        <View className="mb-0.5 flex-row items-center justify-between">
          <Text variant="caption" weight="semibold" tone="muted">
            Orca
          </Text>
          <Text variant="caption" tone="muted">
            {t('onboarding.notificationOnboardingPreview.now', 'now')}
          </Text>
        </View>
        <Text variant="subhead" weight="semibold" numberOfLines={1}>
          {notification.title}
        </Text>
        <Text variant="footnote" tone="muted" numberOfLines={1}>
          {notification.body}
        </Text>
      </View>
    </View>
  )
}

function bannerMotion(progress: Animated.Value) {
  return {
    opacity: progress,
    transform: [
      {
        translateY: progress.interpolate({
          inputRange: [0, 1],
          outputRange: [SLIDE_FROM_Y, 0]
        })
      }
    ]
  }
}
