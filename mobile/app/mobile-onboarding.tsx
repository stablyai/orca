import { useCallback, useMemo, useRef, useState } from 'react'
import { Animated, BackHandler, Easing, type LayoutChangeEvent } from 'react-native'
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router'
import { SafeAreaView } from 'react-native-safe-area-context'
import { OrcaLogo } from '../src/components/icons/OrcaLogo'
import { ensureNotificationPermissions } from '../src/notifications/delivery-policy/notification-permissions'
import {
  MobileOnboardingPage,
  type MobileOnboardingBusyChoice,
  type NotificationOnboardingChoice
} from '../src/onboarding/MobileOnboardingPage'
import { parseMobileOnboardingSteps } from '../src/onboarding/mobile-onboarding-plan'
import { PUSH_CURVE, PUSH_SLIDE_MS } from '../src/navigation/push-motion'
import { useReducedMotionEnabled } from '../src/platform/accessibility/use-reduced-motion'
import {
  saveDefaultSessionView,
  type MobileSessionView
} from '../src/storage/session-view-preferences'
import { setRemotePushEnabled } from '../src/notifications/push-registration'
import { useMobileTranslation } from '../src/i18n/use-mobile-translation'
import { Text } from '../src/ui/components/Text'
import { cn, View } from '../src/ui/primitives'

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
  const t = useMobileTranslation()
  const router = useRouter()
  const steps = useMemo(() => parseMobileOnboardingSteps(rawSteps), [rawSteps])
  // Measure pager viewport: iPad sheet is narrower than window; null waits for first layout.
  const [width, setWidth] = useState<number | null>(null)
  const [activeIndex, setActiveIndex] = useState(0)
  const [busyChoice, setBusyChoice] = useState<MobileOnboardingBusyChoice>(null)
  const [error, setError] = useState<string | null>(null)
  const choiceInFlightRef = useRef(false)
  const slideProgress = useRef(new Animated.Value(0)).current
  const reducedMotionEnabled = useReducedMotionEnabled()

  // Block Android hardware Back too; stack gesture settings alone cannot require every onboarding choice.
  useFocusEffect(
    useCallback(() => {
      const subscription = BackHandler.addEventListener('hardwareBackPress', () => true)
      return () => subscription.remove()
    }, [])
  )

  const continueToApp = useCallback(() => {
    router.replace(hostId ? `/h/${hostId}` : '/')
  }, [hostId, router])

  const advanceOrContinue = useCallback(() => {
    const nextIndex = activeIndex + 1
    if (nextIndex >= steps.length) {
      continueToApp()
      return
    }
    setActiveIndex(nextIndex)
    setError(null)
    Animated.timing(slideProgress, {
      toValue: nextIndex,
      // Preserve carousel continuity while honoring reduced motion.
      duration: reducedMotionEnabled === true ? 0 : PUSH_SLIDE_MS,
      easing: Easing.bezier(...PUSH_CURVE),
      useNativeDriver: true
    }).start(() => {
      // Cancelled cosmetic animation must not block the next choice after previous choice persisted.
      setBusyChoice(null)
      choiceInFlightRef.current = false
    })
  }, [activeIndex, continueToApp, reducedMotionEnabled, slideProgress, steps.length])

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
        setBusyChoice(null)
        choiceInFlightRef.current = false
      }
    },
    [advanceOrContinue, t]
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
        const enabled = choice === 'enable' ? await ensureNotificationPermissions() : false
        await setRemotePushEnabled(enabled)
        advanceOrContinue()
      } catch {
        setError(
          t(
            'app.mobileOnboarding.notificationSettingsFailed',
            'Notification settings could not be updated. Try again.'
          )
        )
        setBusyChoice(null)
        choiceInFlightRef.current = false
      }
    },
    [advanceOrContinue, t]
  )

  const translateX = useMemo(
    () => Animated.multiply(slideProgress, -(width ?? 0)),
    [slideProgress, width]
  )
  const onViewportLayout = useCallback((event: LayoutChangeEvent) => {
    const measured = event.nativeEvent.layout.width
    // Ignore transient zero width to keep slides visible.
    if (measured > 0) {
      setWidth(measured)
    }
  }, [])

  return (
    <View className="flex-1 bg-background">
      {/* Measures its real overlap, which is none at the top of the modal sheet this opens in. */}
      <SafeAreaView style={SAFE_AREA_FILL}>
        <View className="min-h-13 flex-row items-center gap-2 px-4">
          <OrcaLogo size={22} />
          <Text weight="bold">Orca</Text>
          {steps.length > 1 ? (
            <View
              accessible
              accessibilityRole="progressbar"
              accessibilityLabel={t('app.mobileOnboarding.progress', 'Onboarding progress')}
              accessibilityValue={{
                text: t('app.mobileOnboarding.stepProgress', 'Step {{step}} of {{total}}', {
                  step: activeIndex + 1,
                  total: steps.length
                })
              }}
              // Centred on the row whatever the step count; the brand stays leading.
              className="absolute inset-x-0 flex-row items-center justify-center gap-2"
              pointerEvents="none"
            >
              {steps.map((step, index) => (
                <View
                  key={step}
                  className={cn(
                    'h-2 rounded-full',
                    index === activeIndex ? 'w-6 bg-foreground' : 'w-2 bg-separator'
                  )}
                />
              ))}
            </View>
          ) : null}
        </View>

        <View className="flex-1 overflow-hidden" onLayout={onViewportLayout}>
          {width === null ? null : (
            <Animated.View
              style={{
                height: '100%',
                flexDirection: 'row',
                width: width * steps.length,
                transform: [{ translateX }]
              }}
            >
              {steps.map((step, index) => (
                <MobileOnboardingPage
                  key={step}
                  step={step}
                  width={width}
                  active={index === activeIndex}
                  busyChoice={busyChoice}
                  error={error}
                  onSessionChoice={(view) => void chooseSessionView(view)}
                  onNotificationChoice={(choice) => void chooseNotifications(choice)}
                />
              ))}
            </Animated.View>
          )}
        </View>
      </SafeAreaView>
    </View>
  )
}

const SAFE_AREA_FILL = { flex: 1 }

function firstParam(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value
}
