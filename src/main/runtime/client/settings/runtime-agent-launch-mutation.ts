import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { haveSameDisabledTuiAgents } from '../../../../shared/agent-launch/catalog/tui-agent-selection'
import { hermesLaunchNeedsPlugin } from '../../../hermes/hermes-arguments-profile'
import {
  agentLaunchSettingsMutationUpdates,
  projectAgentLaunchSettings,
  type AgentLaunchSettings,
  type AgentLaunchSettingsMutation
} from '../../../../shared/agent-launch/choices/agent-launch-settings'
import { agentLaunchSettingsRollbackUpdates } from '../../terminal/launch/agent-launch-settings-rollback'

type AgentLaunchMutationStore = Pick<
  RuntimeStore,
  'getSettings' | 'updateSettings' | 'runDurableMutation'
>

export type AgentLaunchMutationCommit = {
  settings: AgentLaunchSettings
  reconcileHooks: boolean
  reconcileHermesHooks: boolean
}

/** Applies `mutation` in one durable write. A refused edit applies nothing and throws after the
 *  write: thrown inside it, the profile writer would freeze every later save as partial state. */
export async function commitAgentLaunchMutation(
  store: AgentLaunchMutationStore | null,
  mutation: AgentLaunchSettingsMutation
): Promise<AgentLaunchMutationCommit> {
  if (!store?.getSettings || !store.updateSettings || !store.runDurableMutation) {
    throw new Error('runtime_unavailable')
  }
  const getSettings = store.getSettings.bind(store)
  const applySettings = store.updateSettings.bind(store)
  const committed = await store.runDurableMutation<
    AgentLaunchMutationCommit | { refusal: unknown }
  >(() => {
    const before = getSettings()
    let updates: ReturnType<typeof agentLaunchSettingsMutationUpdates>
    try {
      updates = agentLaunchSettingsMutationUpdates(before, mutation, process.platform)
    } catch (refusal) {
      return { value: { refusal }, persist: false }
    }
    applySettings(updates, { notifyListeners: true })
    const applied = getSettings()
    return {
      value: {
        settings: projectAgentLaunchSettings(applied, process.platform),
        reconcileHooks:
          updates.disabledTuiAgents !== undefined &&
          !haveSameDisabledTuiAgents(before.disabledTuiAgents, applied.disabledTuiAgents),
        reconcileHermesHooks: hermesLaunchNeedsPlugin(before, applied)
      },
      writtenHostIds: [],
      rollback: () => {
        const rollback = agentLaunchSettingsRollbackUpdates(before, applied, getSettings(), updates)
        if (Object.keys(rollback).length > 0) {
          applySettings(rollback, { notifyListeners: true })
        }
      }
    }
  })
  if ('refusal' in committed) {
    throw committed.refusal
  }
  return committed
}
