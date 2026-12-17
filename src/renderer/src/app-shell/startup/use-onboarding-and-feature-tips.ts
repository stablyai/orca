import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { onOnboardingReopened } from '../../components/onboarding/show-onboarding-event'
import { shouldShowOnboarding } from '../../components/onboarding/should-show-onboarding'
import {
  getFeatureTipsAppOpenDecision,
  isCliFeatureTipCompleted
} from '../../components/feature-tips/feature-tip-startup-gate'
import {
  shouldSuppressAutomaticChatUiLaunchTip,
  trackChatUiFeatureTipExposure,
  trackChatUiFeatureTipShown,
  trackCmdJPaletteFeatureTipShown,
  trackOrcaCliFeatureTipShown
} from '../../components/feature-tips/feature-tip-telemetry'
import { useAppStore } from '@/store'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { isMainWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { isWebClientLocation } from '../platform/web-client-location'
import { isPairedWebClientWindow } from '../chrome/desktop-window-chrome'
import { isAppRailIntroAudience } from '../../components/app-rail/intro/app-rail-intro-audience'
import { openAppRailIntro } from '../../components/app-rail/intro/app-rail-intro-actions'
import { useBotsEnabled, useHasBot } from '../../lib/bot-catalog-read'
import type { OnboardingState } from '../../../../shared/onboarding/onboarding-state-types'
import { appStoreActions } from '@/store/actions'
import { selectOnboardingSettled } from '@/store/onboarding/onboarding-settled-gate'

export type OnboardingGate = ReturnType<typeof useOnboardingAndFeatureTips>

/** Keep feature-tip education suppressed until onboarding state is known. */
export function useOnboardingAndFeatureTips() {
  const [onboarding, setOnboarding] = useState<OnboardingState | null>(null)
  const [onboardingLoaded, setOnboardingLoaded] = useState(false)
  const [featureTipCliInstalled, setFeatureTipCliInstalled] = useState<boolean | null>(null)
  const [chatUiHereCornerCardOpen, setChatUiHereCornerCardOpen] = useState(false)
  const promptedThisSessionRef = useRef(false)
  const suppressedByOnboardingThisSessionRef = useRef(false)
  const appRailIntroDecidedRef = useRef(false)

  const activeModal = useAppStoreKey('activeModal')
  const settings = useAppStoreKey('settings')
  const persistedUIReady = useAppStoreKey('persistedUIReady')
  const featureTipsSeenIds = useAppStoreKey('featureTipsSeenIds')
  const featureInteractions = useAppStoreKey('featureInteractions')
  const chatUiLaunchTipVariant = useAppStoreKey('chatUiLaunchTipVariant')
  const contextualToursAutoEligible = useAppStoreKey('contextualToursAutoEligible')
  const onboardingSettled = useAppStoreFields(
    ['persistedUIReady', 'onboardingSettled'],
    selectOnboardingSettled
  )
  const contextualTourActive = useAppStoreKey('activeContextualTourId', (id) => id !== null)
  const botsEnabled = useBotsEnabled()
  const needsBotTipCheck =
    onboardingSettled &&
    botsEnabled &&
    !isWebClientLocation() &&
    persistedUIReady &&
    onboardingLoaded &&
    !shouldShowOnboarding(onboarding) &&
    !featureTipsSeenIds.includes('bots-teammate')
  const hasBot = useHasBot(needsBotTipCheck)
  const actions = appStoreActions

  const applyStartupOnboardingState = useCallback((state: OnboardingState): void => {
    setOnboarding(state)
    setOnboardingLoaded(true)
  }, [])

  useEffect(() => {
    return onOnboardingReopened(setOnboarding)
  }, [])

  useEffect(() => {
    // Suppress tours during unknown onboarding so first-run users cannot consume them before onboarding.
    const suppressTours = !onboardingLoaded || shouldShowOnboarding(onboarding)
    actions.setContextualToursOnboardingVisible(suppressTours)
  }, [actions, onboarding, onboardingLoaded])

  useEffect(() => {
    if (!persistedUIReady || !onboardingLoaded || contextualToursAutoEligible !== null) {
      return
    }
    // Classify existing profiles once; auto-tour only first-run onboarding users.
    actions.setContextualToursAutoEligible(shouldShowOnboarding(onboarding))
  }, [actions, contextualToursAutoEligible, onboarding, onboardingLoaded, persistedUIReady])

  useEffect(() => {
    if (!onboardingSettled) {
      return
    }

    let cancelled = false
    void window.api.cli
      .getInstallStatus()
      .then((status) => {
        if (cancelled) {
          return
        }
        setFeatureTipCliInstalled(isCliFeatureTipCompleted(status))
      })
      .catch(() => {
        if (!cancelled) {
          setFeatureTipCliInstalled(true)
        }
      })

    return () => {
      cancelled = true
    }
  }, [onboardingSettled])

  useEffect(() => {
    if (!persistedUIReady) {
      return
    }

    let cancelled = false
    void window.api.onboarding
      .getChatUiLaunchTipVariant()
      .then((variant) => {
        if (!cancelled) {
          actions.setChatUiLaunchTipVariant(variant)
        }
      })
      .catch(() => {
        // Fail closed without holding other tips behind this read.
        if (!cancelled) {
          actions.setChatUiLaunchTipVariant('none')
        }
      })

    return () => {
      cancelled = true
    }
  }, [actions, persistedUIReady])

  useEffect(() => {
    if (!isMainWindow()) {
      return
    }
    if (persistedUIReady && settings?.experimentalAppRail === true) {
      appRailIntroDecidedRef.current = true
    }
    const featureTipsDecision = getFeatureTipsAppOpenDecision({
      activeModal,
      cliInstalled: featureTipCliInstalled,
      hasBot,
      featureTipsSeenIds: useAppStore.getState().featureTipsSeenIds,
      featureInteractions,
      chatUiLaunchTipVariant,
      onboarding,
      onboardingSettled,
      contextualTourActive,
      persistedUIReady,
      promptedThisSession: promptedThisSessionRef.current,
      settings,
      suppressedByOnboardingThisSession: suppressedByOnboardingThisSessionRef.current,
      webClient: isWebClientLocation(),
      botsEnabled
    })

    if (featureTipsDecision.kind === 'suppress-for-onboarding') {
      // Avoid a second education modal during first-run onboarding.
      suppressedByOnboardingThisSessionRef.current = true
      return
    }

    if (featureTipsDecision.kind === 'idle') {
      // Decided once, at the first launch moment with no tip due, so it never pops up mid-session.
      if (appRailIntroDecidedRef.current) {
        return
      }
      appRailIntroDecidedRef.current = true
      if (
        !isWebClientLocation() &&
        !isPairedWebClientWindow() &&
        isAppRailIntroAudience(useAppStore.getState())
      ) {
        promptedThisSessionRef.current = true
        void openAppRailIntro().catch(console.error)
      }
      return
    }

    if (featureTipsDecision.kind !== 'open') {
      return
    }

    if (featureTipsDecision.tipId === 'chat-ui-here' && chatUiLaunchTipVariant) {
      trackChatUiFeatureTipExposure(chatUiLaunchTipVariant, settings ?? null)
      if (shouldSuppressAutomaticChatUiLaunchTip(settings ?? null)) {
        // Suppressed profiles leave this launch available for the next pending tip.
        actions.markFeatureTipsSeen(['chat-ui-here'])
        return
      }
    }

    promptedThisSessionRef.current = true
    if (featureTipsDecision.tipId === 'orca-cli') {
      trackOrcaCliFeatureTipShown('app_open')
    } else if (featureTipsDecision.tipId === 'cmd-j-palette') {
      trackCmdJPaletteFeatureTipShown('app_open')
    } else if (featureTipsDecision.tipId === 'chat-ui-here' && chatUiLaunchTipVariant) {
      trackChatUiFeatureTipShown(chatUiLaunchTipVariant)
    }
    // Mark seen when shown so a crash before dismissal cannot repeat the tip.
    actions.markFeatureTipsSeen([featureTipsDecision.tipId])
    if (featureTipsDecision.tipId === 'chat-ui-here' && chatUiLaunchTipVariant === 'chat-ui-off') {
      // Terminal-default profiles get the nonblocking card; chat users still acknowledge the modal.
      setChatUiHereCornerCardOpen(true)
      return
    }
    actions.openModal('feature-tips', {
      source: 'app_open',
      tipId: featureTipsDecision.tipId
    })
  }, [
    activeModal,
    actions,
    botsEnabled,
    chatUiLaunchTipVariant,
    contextualTourActive,
    featureTipCliInstalled,
    featureInteractions,
    featureTipsSeenIds,
    hasBot,
    onboarding,
    onboardingSettled,
    persistedUIReady,
    settings
  ])

  const shouldRender = onboarding !== null && shouldShowOnboarding(onboarding)
  return useMemo(
    () => ({
      applyStartupOnboardingState,
      onboarding,
      setOnboarding,
      shouldRender,
      chatUiHereCornerCardOpen,
      setChatUiHereCornerCardOpen
    }),
    [applyStartupOnboardingState, onboarding, shouldRender, chatUiHereCornerCardOpen]
  )
}
