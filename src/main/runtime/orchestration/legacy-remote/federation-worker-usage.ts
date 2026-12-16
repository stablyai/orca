import { defineOrchestrationMethod } from '../../rpc/methods/orchestration/access/orchestration-method-access'
import { FederationWorkerUsageParams } from '../../../../shared/rpc-contract/orchestration/orchestration-federation-control-params'
import type { AutomationRunUsage } from '../../../../shared/automations/history/automation-run'
import {
  agentUsageProvider,
  collectAgentWindowUsage,
  unavailableAgentUsage
} from '../../../usage/agent-window/agent-window-usage'
import { requireHomeAttachment } from './federation-attachment-observation'

/** A paired home's settled worker Dispatch that ran on this server: its usage, from this server's
 *  usage logs, over the window the home names. The home records it on its own Dispatch. */
export const ORCHESTRATION_FEDERATION_WORKER_USAGE_METHOD = defineOrchestrationMethod({
  name: 'orchestration.federationWorkerUsage',
  access: { kind: 'localOnly', targets: { dispatchId: 'dispatch' } },
  permission: 'workspace',
  share: 'not-shared',
  callers: { phone: 'refused', teammate: 'refused' },
  params: FederationWorkerUsageParams,
  handler: async (
    params,
    { runtime, authenticatedCallerFingerprint }
  ): Promise<AutomationRunUsage> => {
    const attachment = requireHomeAttachment(
      runtime,
      params.dispatchId,
      authenticatedCallerFingerprint
    )
    if (!attachment.worktree_id) {
      return unavailableAgentUsage(
        Date.now(),
        agentUsageProvider(params.agent),
        'no_matching_session',
        'This worker never started an agent.'
      )
    }
    return collectAgentWindowUsage(
      params.agent,
      {
        worktreeId: attachment.worktree_id,
        terminalSessionId: null,
        providerSessionId: null,
        startedAt: params.startedAt,
        completedAt: params.completedAt
      },
      runtime.agentUsageClients() ?? { claudeUsage: null, codexUsage: null }
    )
  }
})
