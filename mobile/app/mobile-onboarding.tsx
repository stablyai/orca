import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Animated,
  AppState,
  BackHandler,
  Easing,
  Linking,
  Text,
  View,
  type LayoutChangeEvent
} from 'react-native'
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router'
import { SafeAreaView } from 'react-native-safe-area-context'
import { ChevronLeft } from 'lucide-react-native'
import { OrcaLogo } from '../src/components/icons/OrcaLogo'
import { NavBarButton } from '../src/components/nav-bar/NavBarButton'
import {
  ensureNotificationPermissions,
  getNotificationPermissionState
} from '../src/notifications/delivery-policy/notification-permissions'
import {
  MobileOnboardingPage,
  type MobileOnboardingBusyChoice,
  type NotificationOnboardingChoice
} from '../src/onboarding/MobileOnboardingPage'
import { OnboardingProgressDots } from '../src/onboarding/OnboardingProgressDots'
import { parseMobileOnboardingSteps } from '../src/onboarding/mobile-onboarding-plan'
import { PUSH_CURVE, PUSH_SLIDE_MS } from '../src/navigation/push-motion'
import { useReduceMotion } from '../src/platform/accessibility/use-reduced-motion'
import { mobileOnboardingStylesSheet } from '../src/onboarding/mobile-onboarding-styles'
import {
  saveDefaultSessionView,
  type MobileSessionView
} from '../src/storage/session-view-preferences'
import { setRemotePushEnabled } from '../src/notifications/push-registration'
import { useMobileTranslation } from '../src/i18n/use-mobile-translation'
import { useThemedStyles } from '../src/theme/themed-styles'

export default function MobileOnboardingScreen() {
  const params = useLocalSearchParams<{
    hostId?: string | string[]
    steps?: string | string[]
  }>()
  const hostId = firstParam(params.hostId)
  const rawSteps = firstParam(params.steps)

  return (
    <MobileOnboardingFlow
      key={`${hostId ?? 'home'}:${rawSteps ?? 'all'}`}
      hostId={hostId}
      rawSteps={rawSteps}
    />
  )
}

function MobileOnboardingFlow({
  hostId,
  rawSteps
}: {
  hostId: string | undefined
  rawSteps: string | undefined
}) {
  const styles = useThemedStyles(mobileOnboardingStylesSheet)
  const t = useMobileTranslation()
  const router = useRouter()
  const steps = useMemo(() => parseMobileOnboardingSteps(rawSteps), [rawSteps])
  // Measure pager viewport: iPad sheet is narrower than window; null waits for first layout.
  const [width, setWidth] = useState<number | null>(null)
  const [activeIndex, setActiveIndex] = useState(0)
  const [busyChoice, setBusyChoice] = useState<MobileOnboardingBusyChoice>(null)
  const [error, setError] = useState<string | null>(null)
  const [notificationsBlocked, setNotificationsBlocked] = useState(false)
  const choiceInFlightRef = useRef(false)
  const slideProgress = useRef(new Animated.Value(0)).current
  const reducedMotionEnabled = useReduceMotion()

  const continueToApp = useCallback(() => {
    // Home may be waiting underneath; going back to it keeps its page, where a replace would load a second one.
    if (hostId) {
      router.replace(`/h/${hostId}`)
    } else {
      router.dismissTo('/')
    }
  }, [hostId, router])

  const release = useCallback(() => {
    setBusyChoice(null)
    choiceInFlightRef.current = false
  }, [])

  const slideTo = useCallback(
    (index: number) => {
      setActiveIndex(index)
      setError(null)
      setNotificationsBlocked(false)
      Animated.timing(slideProgress, {
        toValue: index,
        // Preserve carousel continuity while honoring reduced motion.
        duration: reducedMotionEnabled === true ? 0 : PUSH_SLIDE_MS,
        easing: Easing.bezier(...PUSH_CURVE),
        useNativeDriver: true
        // Cancelled cosmetic animation must not block the next choice after previous choice persisted.
      }).start(release)
    },
    [reducedMotionEnabled, release, slideProgress]
  )

  const advanceOrContinue = useCallback(() => {
    const nextIndex = activeIndex + 1
    if (nextIndex >= steps.length) {
      continueToApp()
    } else {
      slideTo(nextIndex)
    }
  }, [activeIndex, continueToApp, slideTo, steps.length])

  const goBack = useCallback(() => {
    if (activeIndex > 0 && !choiceInFlightRef.current) {
      choiceInFlightRef.current = true
      slideTo(activeIndex - 1)
    }
  }, [activeIndex, slideTo])

  // Android's Back goes a step back but never out; stack gesture settings alone cannot require every onboarding choice.
  useFocusEffect(
    useCallback(() => {
      const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
        goBack()
        return true
      })
      return () => subscription.remove()
    }, [goBack])
  )

  const chooseSessionView = useCallback(
    async (view: MobileSessionView) => {
      // Ref prevents rapid taps persisting conflicting choices before state disables buttons.
      if (choiceInFlightRef.current) {
        return
      }
      choiceInFlightRef.current = true
      setBusyChoice(view)
      setError(null)
      try {
        await saveDefaultSessionView(view)
        advanceOrContinue()
      } catch {
        setError(
          t('app.mobileOnboarding.saveChoiceFailed', 'Your choice could not be saved. Try again.')
        )
        release()
      }
    },
    [advanceOrContinue, release, t]
  )

  const chooseNotifications = useCallback(
    async (choice: NotificationOnboardingChoice) => {
      if (choiceInFlightRef.current) {
        return
      }
      choiceInFlightRef.current = true
      setBusyChoice(choice)
      setError(null)
      try {
        const couldAsk = choice === 'enable' && (await getNotificationPermissionState()).canAskAgain
        const enabled = choice === 'enable' && (await ensureNotificationPermissions())
        if (choice === 'enable' && !enabled && !couldAsk) {
          // The system asked nothing, so this is no answer yet.
          setNotificationsBlocked(true)
          release()
          return
        }
        // From here a failure is about saving, which Settings can't help with.
        setNotificationsBlocked(false)
        await setRemotePushEnabled(enabled)
        advanceOrContinue()
      } catch {
        setError(
          t(
            'app.mobileOnboarding.notificationSettingsFailed',
            'Notification settings could not be updated. Try again.'
          )
        )
        release()
      }
    },
    [advanceOrContinue, release, t]
  )

  useEffect(() => {
    if (!notificationsBlocked) {
      return undefined
    }
    let asking = true
    const subscription = AppState.addEventListener('change', (next) => {
      if (next === 'active') {
        void getNotificationPermissionState()
          .then(({ granted }) => (asking && granted ? chooseNotifications('enable') : undefined))
          .catch(() => {})
      }
    })
    return () => {
      asking = false
      subscription.remove()
    }
  }, [chooseNotifications, notificationsBlocked])

  const translateX = useMemo(
    () => Animated.multiply(slideProgress, -(width ?? 0)),
    [slideProgress, width]
  )
  const { backOpacity, brandOpacity } = useMemo(() => {
    const fade = (outputRange: number[]) =>
      slideProgress.interpolate({ inputRange: [0, 1], outputRange, extrapolate: 'clamp' })
    return { backOpacity: fade([0, 1]), brandOpacity: fade([1, 0]) }
  }, [slideProgress])
  const onViewportLayout = useCallback((event: LayoutChangeEvent) => {
    const measured = event.nativeEvent.layout.width
    // Ignore transient zero width to keep slides visible.
    if (measured > 0) {
      setWidth(measured)
    }
  }, [])

  return (
    <SafeAreaView style={styles.container}>
      <View style={styles.bar}>
        <Animated.View style={[styles.brand, { opacity: brandOpacity }]}>
          <OrcaLogo size={22} />
          <Text style={styles.brandName}>Orca</Text>
        </Animated.View>
        {steps.length > 1 ? (
          <OnboardingProgressDots slide={slideProgress} active={activeIndex} total={steps.length} />
        ) : null}
        <Animated.View
          style={[styles.back, { opacity: backOpacity }]}
          pointerEvents={activeIndex > 0 ? 'auto' : 'none'}
          accessibilityElementsHidden={activeIndex === 0}
          importantForAccessibility={activeIndex > 0 ? 'auto' : 'no-hide-descendants'}
        >
          <NavBarButton
            icon={ChevronLeft}
            accessibilityLabel={t('common.back', 'Back')}
            onPress={goBack}
          />
        </Animated.View>
      </View>

      <View style={styles.carouselViewport} onLayout={onViewportLayout}>
        {width === null ? null : (
          <Animated.View
            style={[
              styles.carouselTrack,
              { width: width * steps.length, transform: [{ translateX }] }
            ]}
          >
            {steps.map((step, index) => (
              <MobileOnboardingPage
                key={step}
                step={step}
                width={width}
                active={index === activeIndex}
                busyChoice={busyChoice}
                error={error}
                notificationsBlocked={notificationsBlocked}
                onOpenSettings={() => void Linking.openSettings()}
                onSessionChoice={(view) => void chooseSessionView(view)}
                onNotificationChoice={(choice) => void chooseNotifications(choice)}
              />
            ))}
          </Animated.View>
        )}
      </View>
    </SafeAreaView>
  )
}

function firstParam(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value
}
