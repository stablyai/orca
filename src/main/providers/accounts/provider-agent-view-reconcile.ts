import { isAgentStatusHooksEnabledForAgent } from '../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { isHookStartupQuitting } from '../../agent-hooks/installation/agent-hook-birth-proof'
import type { ClaudeAgentViewService } from '../../claude/agent-view/agent-view-service'
import type { Store } from '../../persistence/loading-store/store'

// Defers Agent View writes behind a pending birth proof, coalescing to one callback per proof.
export function createAgentViewReconciler(
  store: Store,
  agentView: ClaudeAgentViewService
): (proof: Promise<void> | null, settings?: GlobalSettings) => void {
  let deferredProof: Promise<void> | null = null
  return (proof, settings = store.getSettings()) => {
    if (!proof) {
      void agentView.reconcile(settings)
      return
    }
    if (deferredProof === proof) {
      return
    }
    deferredProof = proof
    void proof.then(() => {
      if (deferredProof === proof) {
        deferredProof = null
      }
      const latest = store.getSettings()
      if (
        !isHookStartupQuitting(store) ||
        latest.claudeSubagentNavigationEnabled === false ||
        !isAgentStatusHooksEnabledForAgent(latest, 'claude')
      ) {
        void agentView.reconcile(latest)
      }
    })
  }
}
