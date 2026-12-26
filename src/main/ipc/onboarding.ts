import {
  advanceAgentHookAdmission,
  pendingAgentHookBirthProof
} from '../agent-hooks/installation/agent-hook-birth-proof'
import { readAgentHookAdmissionPhase } from '../../shared/agent-hook-listener/configuration/agent-hook-consent'
import type { IpcHandleRegistrar } from './lazy-ipc-handle-group'
import { sanitizeOnboardingUpdate } from '../persistence/applying-settings/onboarding-normalization'
import type { Store } from '../persistence/loading-store/store'
import type { OnboardingState } from '../../shared/onboarding/onboarding-state-types'
import type { ChatUiLaunchTipVariant } from '../../shared/feature-education/chat-ui-launch-tip-audience'
import { isChatUiLaunchTipDeferredForConsent } from '../telemetry/chat-ui-launch-tip-cohort'
import { recordAgentHookSetupEnded } from '../telemetry/agent-hook-telemetry'

export function registerOnboardingHandlers(store: Store, ipc: IpcHandleRegistrar): void {
  let firstSetupRecorded: boolean | null = null

  ipc.handle('onboarding:get', (): OnboardingState => store.parts.preferences.getOnboarding())
  // Sanitize untyped IPC keys and values before persisting onboarding state.
  ipc.handle('onboarding:update', (_event, updates: unknown): OnboardingState => {
    const wasClosed = store.parts.preferences.getOnboarding().closedAt != null
    firstSetupRecorded ??= wasClosed
    const wasWaiting = readAgentHookAdmissionPhase(store.getSettings()) === 'waiting'
    const state = store.parts.preferences.updateOnboarding(sanitizeOnboardingUpdate(updates))
    const pending = advanceAgentHookAdmission(store) ?? pendingAgentHookBirthProof()
    if (
      !wasClosed &&
      state.closedAt != null &&
      !firstSetupRecorded &&
      (store.profileBornThisLoad || wasWaiting)
    ) {
      firstSetupRecorded = true
      const outcome = state.outcome === 'completed' ? 'completed' : 'dismissed'
      const report = () =>
        recordAgentHookSetupEnded(store, outcome, pendingAgentHookBirthProof() !== null)
      if (pending) {
        void pending.finally(report)
      } else {
        report()
      }
    }
    return state
  })
  // 'none' skips the tip this launch without marking it seen, so it returns once consent resolves.
  ipc.handle('onboarding:getChatUiLaunchTipVariant', (): ChatUiLaunchTipVariant =>
    isChatUiLaunchTipDeferredForConsent()
      ? 'none'
      : store.parts.preferences.getChatUiLaunchTipVariant()
  )
}
