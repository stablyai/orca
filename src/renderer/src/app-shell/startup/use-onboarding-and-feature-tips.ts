import { useCallback, useEffect, useMemo, useState } from 'react'
import { onOnboardingReopened } from '../../components/onboarding/show-onboarding-event'
import { shouldShowOnboarding } from '../../components/onboarding/should-show-onboarding'
import {
  getDueFeatureTips,
  isCliFeatureTipCompleted
} from '../../components/feature-tips/feature-tip-startup-gate'
import {
  shouldSuppressAutomaticChatUiLaunchTip,
  trackChatUiFeatureTipExposure
} from '../../components/feature-tips/feature-tip-telemetry'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { isMainWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { isWebClientLocation } from '../platform/web-client-location'
import { useBotsEnabled, useHasBot } from '../../lib/bot-catalog'
import type { OnboardingState } from '#shared/onboarding/onboarding-state-types'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store'
import { isFirstShowing } from '@/lib/notifications/corner-card-turns'
import { selectOnboardingSettled } from '@/store/onboarding/onboarding-settled-gate'

export type OnboardingGate = ReturnType<typeof useOnboardingAndFeatureTips>

/** Keep feature-tip education suppressed until onboarding state is known. */
export function useOnboardingAndFeatureTips() {
  const [onboarding, setOnboarding] = useState<OnboardingState | null>(null)
  const [onboardingLoaded, setOnboardingLoaded] = useState(false)
  const [featureTipCliInstalled, setFeatureTipCliInstalled] = useState<boolean | null>(null)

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

  // Settings can install or remove the CLI while its tip waits.
  const settingsOpen = useAppStoreKey('activeView', (view) => view === 'settings')
  useEffect(() => {
    if (!onboardingSettled || settingsOpen) {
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
  }, [onboardingSettled, settingsOpen])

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

  const shouldRender = onboarding !== null && shouldShowOnboarding(onboarding)
  // Avoid more education in the session that showed onboarding.
  const [sawOnboarding, setSawOnboarding] = useState(shouldRender)
  if (shouldRender && !sawOnboarding) {
    setSawOnboarding(true)
  }
  /** Whether later nudges may wait for a turn in the corner at all. */
  const nudgesAllowed =
    isMainWindow() && onboardingSettled && onboarding !== null && !shouldRender && !sawOnboarding
  const surfaceBusy = activeModal !== 'none' || contextualTourActive
  const pendingFeatureTips = useMemo(
    () =>
      nudgesAllowed && !surfaceBusy && settings
        ? getDueFeatureTips({
            cliInstalled: featureTipCliInstalled,
            hasBot,
            featureTipsSeenIds,
            featureInteractions,
            chatUiLaunchTipVariant,
            settings,
            webClient: isWebClientLocation(),
            botsEnabled
          })
        : [],
    [
      nudgesAllowed,
      surfaceBusy,
      settings,
      featureTipCliInstalled,
      hasBot,
      featureTipsSeenIds,
      featureInteractions,
      chatUiLaunchTipVariant,
      botsEnabled
    ]
  )
  const chatUiTipUnwanted =
    pendingFeatureTips.some((tip) => tip.id === 'chat-ui-here') &&
    shouldSuppressAutomaticChatUiLaunchTip(settings)
  useEffect(() => {
    if (chatUiTipUnwanted && chatUiLaunchTipVariant) {
      // Choosing Chat UI on the card leads here too, and was counted when it showed.
      if (isFirstShowing('chat-ui-here')) {
        trackChatUiFeatureTipExposure(chatUiLaunchTipVariant, useAppStore.getState().settings)
      }
      // Kept from coming back if they later return to the terminal.
      actions.markFeatureTipsSeen(['chat-ui-here'])
    }
  }, [chatUiTipUnwanted, chatUiLaunchTipVariant, actions])
  const dueFeatureTipIds = useMemo(
    () =>
      pendingFeatureTips.flatMap((tip) =>
        tip.id === 'chat-ui-here' && chatUiTipUnwanted ? [] : tip.id
      ),
    [pendingFeatureTips, chatUiTipUnwanted]
  )

  return useMemo(
    () => ({
      applyStartupOnboardingState,
      onboarding,
      setOnboarding,
      shouldRender,
      nudgesAllowed,
      dueFeatureTipIds
    }),
    [applyStartupOnboardingState, onboarding, shouldRender, nudgesAllowed, dueFeatureTipIds]
  )
}
