import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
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
import { useAppStore } from '../../store/index'
import { isWebClientLocation } from '../platform/web-client-location'
import { useBotsEnabled, useHasBot } from '../../lib/bot-catalog'
import type { OnboardingState } from '../../../../shared/onboarding/onboarding-state-types'

export type OnboardingGate = ReturnType<typeof useOnboardingAndFeatureTips>

/** Keep feature-tip education suppressed until onboarding state is known. */
export function useOnboardingAndFeatureTips() {
  const [onboarding, setOnboarding] = useState<OnboardingState | null>(null)
  const [onboardingLoaded, setOnboardingLoaded] = useState(false)
  const [featureTipCliInstalled, setFeatureTipCliInstalled] = useState<boolean | null>(null)
  const [chatUiHereCornerCardOpen, setChatUiHereCornerCardOpen] = useState(false)
  const [automaticAccountSwitchingCardOpen, setAutomaticAccountSwitchingCardOpen] = useState(false)
  const promptedThisSessionRef = useRef(false)
  const suppressedByOnboardingThisSessionRef = useRef(false)

  const activeModal = useAppStore((s) => s.activeModal)
  const settings = useAppStore((s) => s.settings)
  const persistedUIReady = useAppStore((s) => s.persistedUIReady)
  const featureTipsSeenIds = useAppStore((s) => s.featureTipsSeenIds)
  const featureInteractions = useAppStore((s) => s.featureInteractions)
  const chatUiLaunchTipVariant = useAppStore((s) => s.chatUiLaunchTipVariant)
  const contextualToursAutoEligible = useAppStore((s) => s.contextualToursAutoEligible)
  const blockingSurfaceVisible = useAppStore((s) => s.contextualToursBlockingSurfaceVisible)
  const botsEnabled = useBotsEnabled()
  const hasBot = useHasBot(botsEnabled && !isWebClientLocation())
  const actions = useAppStore(
    useShallow((s) => ({
      openModal: s.openModal,
      markFeatureTipsSeen: s.markFeatureTipsSeen,
      setChatUiLaunchTipVariant: s.setChatUiLaunchTipVariant,
      setContextualToursAutoEligible: s.setContextualToursAutoEligible,
      setContextualToursOnboardingVisible: s.setContextualToursOnboardingVisible
    }))
  )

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
    if (!persistedUIReady) {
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
  }, [persistedUIReady])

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
    const featureTipsDecision = getFeatureTipsAppOpenDecision({
      activeModal,
      cliInstalled: featureTipCliInstalled,
      hasBot,
      featureTipsSeenIds,
      featureInteractions,
      chatUiLaunchTipVariant,
      onboarding,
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

    if (featureTipsDecision.kind === 'open-automatic-account-switching-card') {
      // Confirmations outside activeModal publish this instead; the effect reruns once they close.
      if (blockingSurfaceVisible) {
        return
      }
      promptedThisSessionRef.current = true
      // The card marks itself seen when it mounts, so a launch that never shows it doesn't use it up.
      setAutomaticAccountSwitchingCardOpen(true)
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
    blockingSurfaceVisible,
    botsEnabled,
    chatUiLaunchTipVariant,
    featureTipCliInstalled,
    featureInteractions,
    featureTipsSeenIds,
    hasBot,
    onboarding,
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
      setChatUiHereCornerCardOpen,
      automaticAccountSwitchingCardOpen,
      setAutomaticAccountSwitchingCardOpen
    }),
    [
      applyStartupOnboardingState,
      onboarding,
      shouldRender,
      chatUiHereCornerCardOpen,
      automaticAccountSwitchingCardOpen
    ]
  )
}
