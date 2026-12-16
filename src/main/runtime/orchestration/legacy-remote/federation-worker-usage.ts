import { defineOrchestrationMethod } from '../../rpc/methods/orchestration/access/orchestration-method-access'
import { FederationWorkerUsageParams } from '#shared/rpc-contract/orchestration/orchestration-federation-control-params'
import type { AutomationRunUsage } from '#shared/automations/history/automation-run'
import {
  agentUsageProvider,
  collectAgentWindowUsage,
  unavailableAgentUsage
} from '../../../usage/agent-window/agent-window-usage'
import { requireHomeAttachment } from './federation-attachment-observation'
import type { RemoteDispatchAttachmentRow } from '../db/orchestration-records'
import { BEFORE_BRIEF_STAGES } from '../workers/usage/worker-dispatch-usage-summary'

/** Start stages a federated attachment can fail in before any agent got its brief; a worktree kept
 *  from such a start holds only earlier sessions. A failed `dispatch_input` may have refused the
 *  write before any of the brief went in, so it is not taken as delivered either. */
const FEDERATED_BEFORE_BRIEF_STAGES = new Set([
  'worktree_create',
  'worktree_resolve',
  'dispatch_input',
  ...BEFORE_BRIEF_STAGES
])

/** Whether an agent took this attachment's brief, so its worktree's sessions may be its own. */
export function federatedAttachmentRanAgent(
  attachment: Pick<RemoteDispatchAttachmentRow, 'state' | 'stage' | 'worktree_id'>
): boolean {
  return (
    attachment.worktree_id !== null &&
    !(attachment.state === 'failed' && FEDERATED_BEFORE_BRIEF_STAGES.has(attachment.stage))
  )
}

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
    if (!federatedAttachmentRanAgent(attachment)) {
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
        completedAt: params.completedAt,
        nextStartedAt: params.nextStartedAt ?? null
      },
      runtime.parts.orchestration.agentUsageClients() ?? { claudeUsage: null, codexUsage: null }
    )
  }
})
