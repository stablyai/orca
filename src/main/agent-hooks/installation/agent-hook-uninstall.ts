import { getClaudeAgentViewService } from '../../claude/agent-view/agent-view-service'
import { agentHookMasterPatch } from '../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import type { Store } from '../../persistence/loading-store/store'
import { pendingAgentHookBirthProof } from './agent-hook-birth-proof'

export async function disableHooksForUninstall(store: Store): Promise<void> {
  const proof = pendingAgentHookBirthProof()
  if (proof) {
    await proof
  }
  await store.updateSettingsAndFlush(
    agentHookMasterPatch(store.getSettings().agentHookAdmission, false),
    { notifyListeners: true }
  )
  const settings = store.getSettings()
  if (settings.agentHookAdmission?.version === 3) {
    const { serializeManagedAgentHookWork } = await import('./managed-agent-hook-controls')
    await serializeManagedAgentHookWork(settings, () => Promise.resolve())
  }
  // Settle the agent-view disable so it cannot rewrite the marker after cleanup.
  await getClaudeAgentViewService().reconcile(store.getSettings())
}
