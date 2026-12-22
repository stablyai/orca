import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import {
  getPendingFeatureTips,
  isCliFeatureTipCompleted
} from '@/components/feature-tips/feature-tip-startup-gate'
import { readHasBot, subscribeToBotChanges } from '@/lib/bot-catalog-snapshot'
import { selectBotsEnabled } from '@/lib/bots-enabled'
import { useAppStore } from '@/store'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import type { ChatUiLaunchTipVariant } from '../../../../shared/feature-education/chat-ui-launch-tip-audience'
import { shouldUseQuiboShell } from './quibo-shell-mode'

const GATE_KEYS = [
  'chatUiLaunchTipVariant',
  'featureInteractions',
  'featureTipsSeenIds',
  'orcaProfileAuthStatus',
  'settings'
] as const

let installed = false

/**
 * Orca's startup gate waits while `chatUiLaunchTipVariant` is null, so holding it null keeps a due
 * tip closed and unseen. With no tip due it is released, and the gate's other onboarding runs.
 */
export function installStartupTipsHold(): void {
  if (installed) {
    return
  }
  installed = true
  let answer: ChatUiLaunchTipVariant | null = null
  let cliInstalled: boolean | null = null
  // Latched: a release after the last tip is settled would open other onboarding mid-session.
  let tipWasDue = false

  const shouldHold = (variant: ChatUiLaunchTipVariant): boolean => {
    if (!shouldUseQuiboShell(false)) {
      return false
    }
    const state = useAppStore.getState()
    const { featureInteractions, featureTipsSeenIds, settings } = state
    if (cliInstalled === null || !settings) {
      return true
    }
    tipWasDue ||=
      getPendingFeatureTips({
        seenTipIds: featureTipsSeenIds,
        cliInstalled,
        hasBot: readHasBot(),
        featureInteractions,
        chatUiLaunchTipVariant: variant,
        settings,
        webClient: isWebClientLocation(),
        botsEnabled: selectBotsEnabled(state)
      }).length > 0
    return tipWasDue
  }

  const apply = (): void => {
    const current = useAppStore.getState().chatUiLaunchTipVariant
    answer = current ?? answer
    if (answer === null) {
      return
    }
    const next = shouldHold(answer) ? null : answer
    if (next !== current) {
      useAppStore.setState({ chatUiLaunchTipVariant: next })
    }
  }

  subscribeAppStoreKeys(GATE_KEYS, apply)
  subscribeToBotChanges(apply)
  void window.api.cli
    .getInstallStatus()
    .then(isCliFeatureTipCompleted, () => true)
    .then((completed) => {
      cliInstalled = completed
      apply()
    })
  apply()
}
